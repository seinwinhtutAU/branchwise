import React, { useEffect, useState, useMemo, useRef, useCallback } from "react";
import type { Session } from "@renderer/lib/auth";
import type { Profile } from "@renderer/components/features/types";
import { apiBaseUrl } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { useUnsavedChangesWarning } from "./GroceryOrderConflict";
import { GroceryStockConflictBanner, parseStockConflict, type StockConflictState } from "./GroceryStockConflictBanner";
import { GroceryVoidedOrders } from "./GroceryVoidedOrders";
import { Card } from "@renderer/components/ui/Card";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { Spinner } from "@renderer/components/ui/Spinner";
import {
  PlusIcon,
  SearchIcon,
  RefreshIcon,
  PrinterIcon,
  PencilIcon,
  UploadIcon,
  TrashIcon,
  WarningIcon,
} from "@renderer/components/ui/icons";
import { Pagination } from "@renderer/components/ui/Pagination";
import {
  TableContainer,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
} from "@renderer/components/ui/Table";
import GroceryGeneralCostPage from "./GroceryGeneralCostPage";
import { GroceryDesktopStockIn, type DesktopEditingStockInOrder } from "./GroceryDesktopStockIn";
import { GroceryDesktopDashboard } from "./GroceryDesktopDashboard";
import { GroceryDesktopManageOther } from "./GroceryDesktopManageOther";
import { GroceryDesktopPos } from "./GroceryDesktopPos";
import { useIsMobile } from "@renderer/lib/useIsMobile";
import { GroceryMobileShell } from "./mobile/GroceryMobileShell";
import { resolveGroceryImageUrl } from "./resolveGroceryImageUrl";
import { ThermalReceiptSlip } from "./mobile/ThermalReceiptSlip";
import type { ReceiptShareData } from "./mobile/receiptImageHelper";
import {
  DEFAULT_GROCERY_BRANCH_ID,
  EXPIRING_SOON_DAYS,
  GROCERY_PAGE_SIZE,
  LOW_STOCK_BOX_THRESHOLD,
} from "./groceryConstants";
import { getLocalTodayString, loadValidDraft } from "./mobile/dateUtils";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  PackageIcon,
  XIcon,
} from "./mobile/mobileIcons";
import {
  formatCompoundUnits as formatCompoundUnitsShared,
  resolveUnitMode,
  type GroceryUnitMode,
} from "./groceryDomainMath";
import { extractGroceryErrorMessage, fetchCompletePurchaseOrder, fetchCompleteSaleOrder, getSubmissionIdempotencyKey, invalidateGroceryOfflineCaches } from "./groceryApi";
import {
  allocateNetItemPaidAmounts,
  extractRecordDate,
  getExpiryStatus,
  isLowStockItem,
  validateReceivedAmount,
} from "./groceryDomainMath";

export function formatMoneyKs(amount: number | string | null | undefined): string {
  if (amount == null || amount === "") return "0";
  const num = typeof amount === "string" ? parseFloat(amount.replace(/,/g, "")) : amount;
  if (isNaN(num)) return "0";
  return num.toLocaleString();
}

function CameraSvgIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"
      />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}

interface ProductMeta {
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
  version?: number;
}

interface SupplierMeta {
  id: number;
  name: string;
}

interface CategoryMeta {
  id: number;
  name: string;
}

interface PaymentMethod {
  id: number;
  name: string;
  code: string;
  is_active: boolean;
}

interface InventoryItem {
  product_id: number;
  stock_code?: string | null;
  product_name: string;
  category_name: string | null;
  pieces_per_box: number;
  unit_mode?: GroceryUnitMode;
  boxes_in_stock: number;
  pieces_in_stock: number;
  buying_price_box: string;
  buying_price_piece: string;
  selling_price_box: string;
  selling_price_piece: string;
  manufacture_date: string | null;
  expire_date: string | null;
  supplier_name: string | null;
  last_inbound_date: string | null;
  last_inbound_time: string | null;
  total_stock_value: string;
  image_url?: string | null;
  image_urls?: string[];
  inventory_image_url?: string | null;
  inventory_image_urls?: string[];
  inventory_version?: number;
}

interface CartItem {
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

interface MovementItem {
  id: number;
  product_id?: number;
  stock_code?: string | null;
  product_name: string;
  category_name?: string | null;
  units_per_box?: number;
  unit_mode?: GroceryUnitMode;
  ref_type: string;
  ref_id: number;
  qty_change: number;
  balance_after: number;
  image_url?: string | null;
  image_urls?: string[];
  created_at: string;
}

interface SaleHistoryItem {
  id: number;
  order_id?: number | null;
  order_version?: number;
  product_id?: number;
  product_name: string;
  stock_code?: string | null;
  category_name?: string | null;
  sale_date: string;
  customer_name: string | null;
  payment_method: string;
  operator_name: string;
  boxes_sold: number;
  pieces_sold: number;
  deducted_units: number;
  price_per_box: number;
  price_per_piece: number;
  total_amount: number;
  paid_amount: number;
  debt_amount: number;
  discount_amount?: number;
  sale_order_no?: string | null;
  profit: number;
  image_url?: string | null;
  image_urls?: string[];
  sale_image_url?: string | null;
  sale_image_urls?: string[];
  created_at: string;
}

interface PurchaseHistoryItem {
  id: number;
  order_id?: number | null;
  order_version?: number;
  product_id: number;
  stock_code?: string | null;
  product_name: string;
  category_name?: string | null;
  pieces_per_box: number;
  unit_mode?: GroceryUnitMode;
  supplier_id: number;
  supplier_name: string;
  purchase_date: string;
  boxes_qty: number;
  pieces_qty: number;
  total_units_in: number;
  price_per_box: number;
  price_per_piece?: number;
  goods_amount?: number;
  freight_total: number;
  total_landed_cost: number;
  cost_per_piece: number;
  manufacture_date: string | null;
  expire_date: string | null;
  operator_name: string;
  image_url?: string | null;
  image_urls?: string[];
  purchase_image_url?: string | null;
  purchase_image_urls?: string[];
  purchase_order_no?: string | null;
  created_at: string;
}

const getPurchaseGoodsAmount = (p: PurchaseHistoryItem): number => {
  if (p.goods_amount != null && !isNaN(p.goods_amount)) return p.goods_amount;
  const bpPiece = p.price_per_piece != null ? p.price_per_piece : (p.pieces_per_box > 0 ? p.price_per_box / p.pieces_per_box : 0);
  return (p.boxes_qty * p.price_per_box) + (p.pieces_qty * bpPiece);
};

const extractDateOnly = (timestampStr?: string | null): string => extractRecordDate(timestampStr);

const getTodayDateStr = (): string => getLocalTodayString();

function getMovementReferenceInfo(
  m: MovementItem,
  purchaseById: Map<number, PurchaseHistoryItem>,
  saleById: Map<number, SaleHistoryItem>
) {
  const padId = String(m.ref_id).padStart(4, "0");
  if (m.ref_type === "PURCHASE" || m.ref_type === "PURCHASE_EDIT" || m.ref_type === "PURCHASE_CANCEL") {
    const pur = purchaseById.get(m.ref_id);
    return {
      refNo: pur?.purchase_order_no || formatGroceryPurchaseNo(m.ref_id, pur?.purchase_date || pur?.created_at || m.created_at),
      relatedText: pur ? `Supplier: ${pur.supplier_name}` : "Purchase Record",
      targetTab: "purchases" as const,
      badgeClass: "font-mono font-bold text-text-primary",
    };
  }
  if (m.ref_type === "SALE" || m.ref_type === "SALE_VOID") {
    const sale = saleById.get(m.ref_id);
    return {
      refNo: sale?.sale_order_no || formatGrocerySaleNo(m.ref_id, sale?.sale_date || sale?.created_at || m.created_at),
      relatedText: sale ? `Customer: ${sale.customer_name || "Walk-in"}` : "POS Sale",
      targetTab: "sales" as const,
      badgeClass: "font-mono font-bold text-text-primary",
    };
  }
  if (m.ref_type === "ADJUSTMENT") {
    return {
      refNo: `ADJ-${padId}`,
      relatedText: "Inventory Count Audit",
      targetTab: null,
      badgeClass: "font-mono font-bold text-text-primary",
    };
  }
  return {
    refNo: `#${m.ref_id}`,
    relatedText: m.ref_type,
    targetTab: null,
    badgeClass: "font-mono font-bold text-text-primary",
  };
}

interface GroceryPosSystemProps {
  session: Session | null;
  profile?: Profile | null;
  onSignOut?: () => void;
  activeSubSection?: string;
  lang?: "en" | "my";
  onSubSectionChange?: (sec: string) => void;
}

const PAGE_SIZE = GROCERY_PAGE_SIZE;

function formatTimestamp(isoStr: string | null | undefined): string {
  if (!isoStr) return "-";
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    const pad = (n: number) => String(n).padStart(2, "0");
    const year = d.getFullYear();
    const month = pad(d.getMonth() + 1);
    const day = pad(d.getDate());
    const hours = pad(d.getHours());
    const mins = pad(d.getMinutes());
    const secs = pad(d.getSeconds());
    return `${year}-${month}-${day} ${hours}:${mins}:${secs}`;
  } catch {
    return isoStr;
  }
}

import {
  formatGroceryDateCode,
  formatGrocerySaleNo,
  formatGroceryPurchaseNo,
  getNextDailyOrderNo,
  getNextStockCode,
} from "./groceryNumbering";

export {
  formatGroceryDateCode,
  formatGrocerySaleNo,
  formatGroceryPurchaseNo,
  getNextDailyOrderNo,
  getNextStockCode,
};

function formatCompoundUnits(
  totalUnits: number,
  unitsPerBox: number = 1,
  isDelta = false,
  unitMode?: string | null,
): string {
  return formatCompoundUnitsShared(totalUnits, unitsPerBox, unitMode, isDelta);
}

function GroceryPhotoThumbnail({
  url,
  onClick,
  title,
  size = "sm",
}: {
  url?: string | null;
  onClick: (e: React.MouseEvent) => void;
  title?: string;
  size?: "xs" | "sm";
}) {
  const sizeClass = size === "xs" ? "w-6 h-6 rounded" : "w-7 h-7 rounded-md";
  return (
    <button
      type="button"
      onClick={onClick}
      title={title || (url ? "Click to view photo" : "Click to attach photo")}
      className={`${sizeClass} shrink-0 border border-border bg-bg-subtle hover:border-brand transition-all overflow-hidden flex items-center justify-center cursor-pointer shadow-2xs hover:scale-105 active:scale-95 group`}
    >
      {url ? (
        <img
          src={resolveGroceryImageUrl(url)}
          alt="Thumbnail"
          className="w-full h-full object-cover"
          onError={(e) => {
            (e.currentTarget as HTMLElement).style.display = "none";
          }}
        />
      ) : (
        <CameraSvgIcon className="w-3.5 h-3.5 text-text-muted group-hover:text-brand" />
      )}
    </button>
  );
}

export interface SuggestOption {
  id: string | number;
  label: string;
  sublabel?: string;
}

interface SearchableSuggestProps {
  value: string;
  onChange: (val: string) => void;
  onSelectOption?: (option: SuggestOption) => void;
  options: SuggestOption[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

function SearchableSuggest({
  value,
  onChange,
  onSelectOption,
  options,
  placeholder = "Type to search...",
  className = "",
  disabled = false,
}: SearchableSuggestProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return options.slice(0, 50);
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.sublabel && opt.sublabel.toLowerCase().includes(q)),
    );
  }, [options, value]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      <input
        type="text"
        disabled={disabled}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setIsOpen(true);
        }}
        onFocus={() => setIsOpen(true)}
        placeholder={placeholder}
        className="w-full h-8 px-2.5 rounded-md border border-border bg-bg-base text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-brand font-medium transition-all"
      />
      {isOpen && filtered.length > 0 && (
        <ul className="absolute z-50 left-0 right-0 top-full mt-1 max-h-52 overflow-y-auto rounded-md border border-border bg-bg-base shadow-lg py-1 text-xs">
          {filtered.map((opt) => (
            <li
              key={opt.id}
              onClick={() => {
                onChange(opt.label);
                onSelectOption?.(opt);
                setIsOpen(false);
              }}
              className="px-2.5 py-1.5 cursor-pointer hover:bg-bg-raised text-text-primary flex items-center justify-between transition-colors"
            >
              <span className="font-medium truncate">{opt.label}</span>
              {opt.sublabel && (
                <span className="text-[10px] text-text-muted ml-2 shrink-0">{opt.sublabel}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function groupSalesHistory(rows: SaleHistoryItem[]) {
    const map = new Map<
      string,
      {
        orderKey: string;
        saleNo: string;
        saleDate: string;
        createdAt: string;
        customer: string;
        paymentMethod: string;
        operatorName: string;
        items: SaleHistoryItem[];
        ids: number[];
        totalBoxes: number;
        totalPieces: number;
        totalBoxAmount: number;
        totalPieceAmount: number;
        totalBill: number;
        totalPaid: number;
        totalDebt: number;
        totalProfit: number;
      }
    >();

    rows.forEach((s) => {
      const saleNo = s.sale_order_no || formatGrocerySaleNo(s.id, s.sale_date || s.created_at);
      const key = s.order_id != null ? `id:${s.order_id}` : `legacy:${saleNo}`;
      if (!map.has(key)) {
        map.set(key, {
          orderKey: key,
          saleNo,
          saleDate: s.sale_date,
          createdAt: s.created_at,
          customer: s.customer_name || "Walk-in",
          paymentMethod: s.payment_method || "Cash",
          operatorName: s.operator_name || "",
          items: [],
          ids: [],
          totalBoxes: 0,
          totalPieces: 0,
          totalBoxAmount: 0,
          totalPieceAmount: 0,
          totalBill: 0,
          totalPaid: 0,
          totalDebt: 0,
          totalProfit: 0,
        });
      }
      const g = map.get(key)!;
      g.items.push(s);
      g.ids.push(s.id);
      g.totalBoxes += s.boxes_sold || 0;
      g.totalPieces += s.pieces_sold || 0;
      g.totalBoxAmount += (s.boxes_sold || 0) * (s.price_per_box || 0);
      g.totalPieceAmount += (s.pieces_sold || 0) * (s.price_per_piece || 0);
      g.totalBill += s.total_amount || 0;
      g.totalPaid += s.paid_amount || 0;
      g.totalDebt += s.debt_amount || 0;
      g.totalProfit += s.profit || 0;
    });
    return Array.from(map.values());
}

function groupPurchasesHistory(rows: PurchaseHistoryItem[]) {
    const map = new Map<
      string,
      {
        orderKey: string;
        purchaseNo: string;
        purchaseDate: string;
        createdAt: string;
        supplierId: number;
        supplierName: string;
        operatorName: string;
        items: PurchaseHistoryItem[];
        ids: number[];
        totalBoxes: number;
        totalPieces: number;
        totalBoxCost: number;
        totalPieceCost: number;
        totalFreight: number;
        totalCost: number;
      }
    >();

    rows.forEach((p) => {
      const purchaseNo = p.purchase_order_no || formatGroceryPurchaseNo(p.id, p.purchase_date || p.created_at);
      const key = p.order_id != null ? `id:${p.order_id}` : `legacy:${purchaseNo}`;
      if (!map.has(key)) {
        map.set(key, {
          orderKey: key,
          purchaseNo,
          purchaseDate: p.purchase_date,
          createdAt: p.created_at,
          supplierId: p.supplier_id,
          supplierName: p.supplier_name || "Direct Supplier",
          operatorName: p.operator_name || "",
          items: [],
          ids: [],
          totalBoxes: 0,
          totalPieces: 0,
          totalBoxCost: 0,
          totalPieceCost: 0,
          totalFreight: 0,
          totalCost: 0,
        });
      }
      const g = map.get(key)!;
      const bpPiece = p.price_per_piece != null ? p.price_per_piece : (p.pieces_per_box > 0 ? p.price_per_box / p.pieces_per_box : 0);
      g.items.push(p);
      g.ids.push(p.id);
      g.totalBoxes += p.boxes_qty || 0;
      g.totalPieces += p.pieces_qty || 0;
      g.totalBoxCost += (p.boxes_qty || 0) * (p.price_per_box || 0);
      g.totalPieceCost += (p.pieces_qty || 0) * bpPiece;
      g.totalFreight += p.freight_total || 0;
      g.totalCost += p.total_landed_cost || 0;
    });
    return Array.from(map.values());
}

export function GroceryPosSystem({
  session,
  profile,
  onSignOut,
  activeSubSection = "groceryPos",
  lang = "en",
  onSubSectionChange,
}: GroceryPosSystemProps) {
  const showToast = useToast();
  const isMobile = useIsMobile();
  const GROCERY_BRANCH_ID = profile?.branch_id || DEFAULT_GROCERY_BRANCH_ID;
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Metadata and live stock
  const [products, setProducts] = useState<ProductMeta[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierMeta[]>([]);
  const [categories, setCategories] = useState<CategoryMeta[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [movements, setMovements] = useState<MovementItem[]>([]);
  const [salesHistory, setSalesHistory] = useState<SaleHistoryItem[]>([]);
  const [purchasesHistory, setPurchasesHistory] = useState<PurchaseHistoryItem[]>([]);

  // POS State (with 1-Hour localStorage draft persistence)
  const DESKTOP_CART_DRAFT_KEY = `grocery_desktop_cart_draft_${GROCERY_BRANCH_ID}`;
  const [cart, setCart] = useState<CartItem[]>(() => {
    const draft = loadValidDraft<{ data?: CartItem[] }>(`grocery_desktop_cart_draft_${profile?.branch_id || DEFAULT_GROCERY_BRANCH_ID}`);
    return Array.isArray(draft?.data) ? draft.data : [];
  });
  useEffect(() => {
    try {
      if (cart.length === 0) {
        localStorage.removeItem(DESKTOP_CART_DRAFT_KEY);
      } else {
        localStorage.setItem(DESKTOP_CART_DRAFT_KEY, JSON.stringify({ savedAt: Date.now(), data: cart }));
      }
    } catch {}
  }, [cart, DESKTOP_CART_DRAFT_KEY]);
  const [customerName, setCustomerName] = useState("");
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<string>("Cash");
  const [paidAmountStr, setPaidAmountStr] = useState<string>("");
  const [posDiscountVal, setPosDiscountVal] = useState<number>(0);
  const [posDiscountMode, setPosDiscountMode] = useState<"amount" | "percent">("amount");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [recentCompletedOrder, setRecentCompletedOrder] = useState<any | null>(null);
  const [completedReceiptData, setCompletedReceiptData] = useState<ReceiptShareData | null>(null);
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);
  const [posSlipPhotos, setPosSlipPhotos] = useState<string[]>([]);
  const [editingPosSaleOrderNo, setEditingPosSaleOrderNo] = useState<string | null>(null);
  const [editingPosSaleMeta, setEditingPosSaleMeta] = useState<{
    orderNo: string;
    saleDate: string;
    ids: number[];
    isSyntheticOrderNo: boolean;
    orderId?: number | null;
    orderVersion?: number;
  } | null>(null);
  const [uploadingPosSlip, setUploadingPosSlip] = useState(false);
  const [addingPaymentMethod, setAddingPaymentMethod] = useState(false);

  // Search queries and advanced filters for individual tables
  const [inventorySearch, setInventorySearch] = useState("");
  const [inventoryCategory, setInventoryCategory] = useState("ALL");
  const [inventoryStatusFilter, setInventoryStatusFilter] = useState<"ALL" | "LOW" | "OUT" | "EXPIRING" | "EXPIRED">("ALL");

  const [salesSearch, setSalesSearch] = useState("");
  const [salesDateMode, setSalesDateMode] = useState<"ALL" | "TODAY" | "SINGLE" | "RANGE">("ALL");
  const [salesSingleDate, setSalesSingleDate] = useState("");
  const [salesStartDate, setSalesStartDate] = useState("");
  const [salesEndDate, setSalesEndDate] = useState("");
  const [salesPaymentFilter, setSalesPaymentFilter] = useState("ALL");

  const [purchasesSearch, setPurchasesSearch] = useState("");
  const [purchasesDateMode, setPurchasesDateMode] = useState<"ALL" | "TODAY" | "SINGLE" | "RANGE">("ALL");
  const [purchasesSingleDate, setPurchasesSingleDate] = useState("");
  const [purchasesStartDate, setPurchasesStartDate] = useState("");
  const [purchasesEndDate, setPurchasesEndDate] = useState("");

  const [movementsSearch, setMovementsSearch] = useState("");
  const [movementsDateMode, setMovementsDateMode] = useState<"ALL" | "TODAY" | "SINGLE" | "RANGE">("ALL");
  const [movementsSingleDate, setMovementsSingleDate] = useState("");
  const [movementsStartDate, setMovementsStartDate] = useState("");
  const [movementsEndDate, setMovementsEndDate] = useState("");

  // Pagination states
  const [inventoryPage, setInventoryPage] = useState(1);
  const [salesPage, setSalesPage] = useState(1);
  const [purchasesPage, setPurchasesPage] = useState(1);
  const [movementsPage, setMovementsPage] = useState(1);

  // AWS-Style Bottom Inspector Panel & Toolbar Actions Dropdown State
  const [inspectedProductId, setInspectedProductId] = useState<number | null>(null);
  const [inspectorTab, setInspectorTab] = useState<"overview" | "purchases" | "sales" | "movements">("overview");
  const [inspectorHeight, setInspectorHeight] = useState<number>(320);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);

  const [inspectedSaleId, setInspectedSaleId] = useState<number | null>(null);
  const [salesActionsMenuOpen, setSalesActionsMenuOpen] = useState(false);

  const [inspectedPurchaseId, setInspectedPurchaseId] = useState<number | null>(null);
  const [saleInspector, setSaleInspector] = useState<{ id: number; rows?: SaleHistoryItem[]; error?: string } | null>(null);
  const [purchaseInspector, setPurchaseInspector] = useState<{ id: number; rows?: PurchaseHistoryItem[]; error?: string } | null>(null);
  const [purchasesActionsMenuOpen, setPurchasesActionsMenuOpen] = useState(false);

  const [inspectedMovementId, setInspectedMovementId] = useState<number | null>(null);
  const [isResizingInspector, setIsResizingInspector] = useState(false);

  const handleStartResizeInspector = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizingInspector(true);
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    const startY = e.clientY;
    const startHeight = inspectorHeight;
    const onMouseMove = (moveEvent: MouseEvent) => {
      const delta = startY - moveEvent.clientY;
      const maxH = Math.floor(window.innerHeight * 0.75);
      setInspectorHeight(Math.max(180, Math.min(maxH, startHeight + delta)));
    };
    const onMouseUp = () => {
      setIsResizingInspector(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  // Multi-Selection State for Batch Deletion
  const [selectedProductIds, setSelectedProductIds] = useState<number[]>([]);
  const [selectedPurchaseIds, setSelectedPurchaseIds] = useState<number[]>([]);
  const [selectedSaleIds, setSelectedSaleIds] = useState<number[]>([]);

  // High-Security Safety Confirmation Modal State
  const [safetyDeleteModal, setSafetyDeleteModal] = useState<{
    type: "products" | "purchases" | "sales";
    ids: number[];
    itemsSummary: string;
    impactDescription?: string;
    warningMessage?: string;
    expectedVersions?: Record<string, number>;
  } | null>(null);
  const [safetyDeleteInput, setSafetyDeleteInput] = useState("");
  const [voidReason, setVoidReason] = useState("");

  // Add Category Modal State
  const [isAddCategoryModalOpen, setIsAddCategoryModalOpen] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");

  // Custom Payment Method Modal State
  const [isAddPaymentModalOpen, setIsAddPaymentModalOpen] = useState(false);
  const [newPaymentName, setNewPaymentName] = useState("");
  const [moneyTargetDate, setMoneyTargetDate] = useState<string | undefined>(undefined);

  // Sale Order Edit State
  const [editingSaleOrderGroup, setEditingSaleOrderGroup] = useState<any | null>(null);
  useUnsavedChangesWarning(Boolean(editingPosSaleMeta?.orderId));
  const [editSaleGroupCustomer, setEditSaleGroupCustomer] = useState("");
  const [editSaleGroupPaymentMethod, setEditSaleGroupPaymentMethod] = useState("Cash");
  const [editSaleGroupPaidStr, setEditSaleGroupPaidStr] = useState("0");
  const [editSaleGroupStaff, setEditSaleGroupStaff] = useState("");

  // Dedicated AWS-Style Data Entry Pages
  const [dataEntryView, setDataEntryView] = useState<"none" | "newProduct" | "newPurchase">("none");
  const [prodExistingPhotoUrls, setProdExistingPhotoUrls] = useState<string[]>([]);
  const [prodPendingPhotos, setProdPendingPhotos] = useState<{ file: File; preview: string }[]>([]);

  useEffect(() => {
    setDataEntryView("none");
  }, [activeSubSection]);

  // Product Create & Edit State
  const [editingProduct, setEditingProduct] = useState<ProductMeta | null>(null);
  const [prodFormName, setProdFormName] = useState("");
  const [prodFormSku, setProdFormSku] = useState("");
  const [prodFormCatId, setProdFormCatId] = useState<number | null>(null);
  const [prodFormCatName, setProdFormCatName] = useState("");
  const [prodFormUnitMode, setProdFormUnitMode] = useState<GroceryUnitMode>("PIECE");
  const [prodFormUnitsPerBoxStr, setProdFormUnitsPerBoxStr] = useState("1");
  const [prodFormBuyingBoxStr, setProdFormBuyingBoxStr] = useState("0");
  const [prodFormBuyingPieceStr, setProdFormBuyingPieceStr] = useState("0");
  const [prodFormBuyingInitialPiece, setProdFormBuyingInitialPiece] = useState<number>(0);
  const [prodFormStockVersion, setProdFormStockVersion] = useState<number>(0);
  const [prodFormStockStartUnits, setProdFormStockStartUnits] = useState<number>(0);
  const [prodFormCountStartedAt, setProdFormCountStartedAt] = useState<string | null>(null);
  const [prodStockConflict, setProdStockConflict] = useState<StockConflictState | null>(null);
  const isAdminUser = profile?.role === "admin" || profile?.role === "development";
  const posSubmitKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const adjustKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const [prodFormSellingBoxStr, setProdFormSellingBoxStr] = useState("0");
  const [prodFormSellingPieceStr, setProdFormSellingPieceStr] = useState("0");
  const [prodFormBoxesOnHandStr, setProdFormBoxesOnHandStr] = useState("0");
  const [prodFormPiecesOnHandStr, setProdFormPiecesOnHandStr] = useState("0");
  const [prodFormMfgDate, setProdFormMfgDate] = useState("");
  const [prodFormExpDate, setProdFormExpDate] = useState("");
  const [archivedPromptProduct, setArchivedPromptProduct] = useState<any | null>(null);
  const [restoringArchived, setRestoringArchived] = useState(false);

  // Desktop Stock In Order State
  const [editingStockInOrder, setEditingStockInOrder] = useState<DesktopEditingStockInOrder | null>(null);

  // Sale Edit Modal State
  const [editingSale, setEditingSale] = useState<SaleHistoryItem | null>(null);
  const [editSaleCustomer, setEditSaleCustomer] = useState("");
  const [editSalePaymentMethod, setEditSalePaymentMethod] = useState("Cash");
  const [editSalePaidStr, setEditSalePaidStr] = useState("");
  const [editSaleStaff, setEditSaleStaff] = useState("");

  // Thermal Receipt Printing State
  const [receiptPreviewData, setReceiptPreviewData] = useState<ReceiptShareData | null>(null);
  const [printingReceiptData, setPrintingReceiptData] = useState<{
    orderId?: string | number;
    date: string;
    customer: string;
    cashier: string;
    paymentMethod: string;
    items: Array<{
      product_name: string;
      boxes_sold: number;
      pieces_sold: number;
      price_per_box: number;
      price_per_piece: number;
    }>;
    total: number;
    paid: number;
    debt: number;
  } | null>(null);

  // Photo Viewer & Uploader Modal State
  const [activePhotoTarget, setActivePhotoTarget] = useState<{
    type: "product" | "purchase" | "inventory" | "sale";
    id: number;
    title: string;
    subtitle?: string;
    coverUrl?: string | null;
    imageUrls: string[];
  } | null>(null);
  const [photoPreviewIndex, setPhotoPreviewIndex] = useState(0);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoActionLoading, setPhotoActionLoading] = useState(false);
  const [photoErrorMessage, setPhotoErrorMessage] = useState<string | null>(null);
  const [isPaidManuallyEdited, setIsPaidManuallyEdited] = useState(false);
  const photoFileInputRef = useRef<HTMLInputElement>(null);

  const headers = useMemo(() => {
    return {
      "Content-Type": "application/json",
      ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
    };
  }, [session]);

  const prodPendingBlobUrlsRef = useRef<string[]>([]);
  const prodBuyPieceAutoRef = useRef(true);
  const prodSellPieceAutoRef = useRef(true);

  const clearPendingProdPhotos = () => {
    prodPendingBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    prodPendingBlobUrlsRef.current = [];
    setProdPendingPhotos([]);
  };

  useEffect(() => {
    return () => {
      prodPendingBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      prodPendingBlobUrlsRef.current = [];
    };
  }, []);

  const loadAbortByScopeRef = useRef<Record<string, AbortController>>({});
  const loadSeqByScopeRef = useRef<Record<string, number>>({});

  const loadAllData = useCallback(async (scopeOrEvent?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money" | unknown) => {
    const scope: "all" | "meta" | "sales" | "purchases" | "inventory" | "money" =
      typeof scopeOrEvent === "string"
        ? (scopeOrEvent as "all" | "meta" | "sales" | "purchases" | "inventory" | "money")
        : "all";

    const seq = (loadSeqByScopeRef.current[scope] ?? 0) + 1;
    loadSeqByScopeRef.current[scope] = seq;
    loadAbortByScopeRef.current[scope]?.abort();
    const controller = new AbortController();
    loadAbortByScopeRef.current[scope] = controller;

    const needMeta = scope === "all" || scope === "meta" || scope === "purchases" || scope === "inventory";
    const needInv = scope === "all" || scope === "meta" || scope === "inventory" || scope === "sales" || scope === "purchases";
    const needMov = scope === "all" || scope === "inventory" || scope === "sales" || scope === "purchases";
    const needSales = scope === "all" || scope === "sales" || scope === "money";
    const needPurchases = scope === "all" || scope === "purchases";

    const showFullSpinner = scope === "all" && products.length === 0 && inventory.length === 0;
    if (showFullSpinner) setLoading(true);
    try {
      const fetchIf = async (enabled: boolean, url: string) => {
        if (!enabled) return null;
        const res = await fetch(url, { headers, signal: controller.signal });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(errBody, `Failed to load grocery data (${res.status})`));
        }
        return res.json();
      };

      const [meta, invData, movData, salData, purData] = await Promise.all([
        fetchIf(needMeta, `${apiBaseUrl}/api/grocery/meta`),
        fetchIf(needInv, `${apiBaseUrl}/api/grocery/inventory?branch_id=${GROCERY_BRANCH_ID}`),
        fetchIf(needMov, `${apiBaseUrl}/api/grocery/movements?branch_id=${GROCERY_BRANCH_ID}&limit=500`),
        fetchIf(needSales, `${apiBaseUrl}/api/grocery/sales?branch_id=${GROCERY_BRANCH_ID}&limit=500`),
        fetchIf(needPurchases, `${apiBaseUrl}/api/grocery/purchases?branch_id=${GROCERY_BRANCH_ID}&limit=500`),
      ]);

      if (seq !== loadSeqByScopeRef.current[scope]) return;

      if (meta) {
        setProducts(meta.products || []);
        setSuppliers(meta.suppliers || []);
        setCategories(meta.categories || []);
        if (meta.payment_methods && meta.payment_methods.length > 0) {
          setPaymentMethods(meta.payment_methods);
        }
      }
      if (invData !== null) setInventory(invData);
      if (movData !== null) setMovements(movData);
      if (salData !== null) setSalesHistory(salData);
      if (purData !== null) setPurchasesHistory(purData);
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError") return;
      const message = err instanceof Error ? err.message : "Failed to load grocery data";
      console.error("Failed to load grocery data", err);
      showToast("error", message);
    } finally {
      if (showFullSpinner && seq === loadSeqByScopeRef.current[scope]) {
        setLoading(false);
      }
    }
  }, [apiBaseUrl, GROCERY_BRANCH_ID, headers, products.length, inventory.length, showToast]);

  const openProductPhotoModal = (p: ProductMeta) => {
    const urls = p.image_urls && p.image_urls.length > 0 ? p.image_urls : p.image_url ? [p.image_url] : [];
    setActivePhotoTarget({
      type: "product",
      id: p.id,
      title: `Product Photos: ${p.name}`,
      subtitle: p.sku_code ? `Stock Code: ${p.sku_code}` : undefined,
      coverUrl: p.image_url || null,
      imageUrls: urls,
    });
    setPhotoPreviewIndex(0);
    setPhotoErrorMessage(null);
  };

  const openProductPhotoModalByProductId = (productId: number, productName?: string) => {
    const prod = products.find((p) => p.id === productId);
    if (prod) {
      openProductPhotoModal(prod);
    } else {
      setActivePhotoTarget({
        type: "product",
        id: productId,
        title: `Product Photos: ${productName || "Product"}`,
        coverUrl: null,
        imageUrls: [],
      });
      setPhotoPreviewIndex(0);
      setPhotoErrorMessage(null);
    }
  };

  const openPurchasePhotoModal = (p: PurchaseHistoryItem, initialIndex = 0) => {
    const urls =
      p.purchase_image_urls && p.purchase_image_urls.length > 0
        ? p.purchase_image_urls
        : p.purchase_image_url
        ? [p.purchase_image_url]
        : [];
    setActivePhotoTarget({
      type: "purchase",
      id: p.id,
      title: "Purchase Slips & Invoices",
      subtitle: `${p.product_name} — Ref #${p.id} (${p.supplier_name})`,
      coverUrl: p.purchase_image_url || null,
      imageUrls: urls,
    });
    setPhotoPreviewIndex(initialIndex);
    setPhotoErrorMessage(null);
  };

  const openSalePhotoModal = (sale: SaleHistoryItem, initialIndex = 0) => {
    const urls =
      sale.sale_image_urls && sale.sale_image_urls.length > 0
        ? sale.sale_image_urls
        : sale.sale_image_url
        ? [sale.sale_image_url]
        : [];
    setActivePhotoTarget({
      type: "sale",
      id: sale.id,
      title: "Payment Slips & Receipts",
      subtitle: `${sale.customer_name || "Customer"} — Order #${sale.id}`,
      coverUrl: sale.sale_image_url || null,
      imageUrls: urls,
    });
    setPhotoPreviewIndex(initialIndex);
    setPhotoErrorMessage(null);
  };

  const openInventoryPhotoModal = (inv: InventoryItem) => {
    const urls = inv.inventory_image_urls && inv.inventory_image_urls.length > 0
      ? inv.inventory_image_urls
      : inv.inventory_image_url
      ? [inv.inventory_image_url]
      : [];
    setActivePhotoTarget({
      type: "inventory",
      id: inv.product_id,
      title: "Inventory & Shelf Photos",
      subtitle: `${inv.product_name} (${inv.category_name || "General"})`,
      coverUrl: inv.inventory_image_url || null,
      imageUrls: urls,
    });
    setPhotoPreviewIndex(0);
    setPhotoErrorMessage(null);
  };

  const handleUploadPhotoFiles = async (files: FileList | File[]) => {
    if (!activePhotoTarget || !files || files.length === 0) return;
    if (activePhotoTarget.type === "sale") return;
    setPhotoUploading(true);
    setPhotoErrorMessage(null);
    try {
      const endpointPrefix =
        activePhotoTarget.type === "product"
          ? "products"
          : activePhotoTarget.type === "purchase"
          ? "purchases"
          : "inventory";

      let lastCover: string | null = null;
      let lastUrls: string[] = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (!file.type.startsWith("image/")) continue;
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch(
          `${apiBaseUrl}/api/grocery/${endpointPrefix}/${activePhotoTarget.id}/images?branch_id=${GROCERY_BRANCH_ID}`,
          {
            method: "POST",
            headers: session ? { Authorization: `Bearer ${session.access_token}` } : {},
            body: formData,
          },
        );
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(errData, `Upload failed: ${file.name}`));
        }
        const data = await res.json();
        lastCover = data.image_url ?? data.purchase_image_url ?? data.inventory_image_url ?? null;
        lastUrls = data.image_urls ?? data.purchase_image_urls ?? data.inventory_image_urls ?? [];
      }

      if (lastUrls.length > 0) {
        setActivePhotoTarget((prev) =>
          prev
            ? {
                ...prev,
                coverUrl: lastCover,
                imageUrls: lastUrls,
              }
            : null,
        );
        invalidateGroceryOfflineCaches();
        setPhotoPreviewIndex(lastUrls.length - 1);
        loadAllData(
          activePhotoTarget.type === "purchase"
            ? "purchases"
            : activePhotoTarget.type === "inventory"
            ? "inventory"
            : "meta"
        );
      }
    } catch (err: unknown) {
      setPhotoErrorMessage(err instanceof Error ? err.message : "Failed to upload photo(s).");
    } finally {
      setPhotoUploading(false);
      if (photoFileInputRef.current) photoFileInputRef.current.value = "";
    }
  };

  const handleSetCoverPhoto = async (url: string) => {
    if (!activePhotoTarget || activePhotoTarget.type === "sale") return;
    setPhotoActionLoading(true);
    setPhotoErrorMessage(null);
    try {
      const endpointPrefix =
        activePhotoTarget.type === "product"
          ? "products"
          : activePhotoTarget.type === "purchase"
          ? "purchases"
          : "inventory";

      const res = await fetch(
        `${apiBaseUrl}/api/grocery/${endpointPrefix}/${activePhotoTarget.id}/cover-image?branch_id=${GROCERY_BRANCH_ID}&image_url=${encodeURIComponent(url)}`,
        {
          method: "PUT",
          headers,
        },
      );
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(errData, "Failed to set cover photo"));
      }
      const data = await res.json();
      const cover = data.image_url ?? data.purchase_image_url ?? data.inventory_image_url ?? null;
      const urls = data.image_urls ?? data.purchase_image_urls ?? data.inventory_image_urls ?? [];
      setActivePhotoTarget((prev) =>
        prev
          ? {
              ...prev,
              coverUrl: cover,
              imageUrls: urls,
            }
          : null,
      );
      invalidateGroceryOfflineCaches();
      setPhotoPreviewIndex(0);
      loadAllData(
        activePhotoTarget.type === "purchase"
          ? "purchases"
          : activePhotoTarget.type === "inventory"
          ? "inventory"
          : "meta"
      );
    } catch (err: unknown) {
      setPhotoErrorMessage(err instanceof Error ? err.message : "Failed to set cover photo");
    } finally {
      setPhotoActionLoading(false);
    }
  };

  const handleDeletePhoto = async (url: string) => {
    if (!activePhotoTarget || activePhotoTarget.type === "sale") return;
    if (!confirm("Are you sure you want to delete this photo?")) return;
    setPhotoActionLoading(true);
    setPhotoErrorMessage(null);
    try {
      const endpointPrefix =
        activePhotoTarget.type === "product"
          ? "products"
          : activePhotoTarget.type === "purchase"
          ? "purchases"
          : "inventory";

      const res = await fetch(
        `${apiBaseUrl}/api/grocery/${endpointPrefix}/${activePhotoTarget.id}/images?branch_id=${GROCERY_BRANCH_ID}&image_url=${encodeURIComponent(url)}`,
        {
          method: "DELETE",
          headers,
        },
      );
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(errData, "Failed to delete photo"));
      }
      const data = await res.json();
      const cover = data.image_url ?? data.purchase_image_url ?? data.inventory_image_url ?? null;
      const urls = data.image_urls ?? data.purchase_image_urls ?? data.inventory_image_urls ?? [];
      setActivePhotoTarget((prev) =>
        prev
          ? {
              ...prev,
              coverUrl: cover,
              imageUrls: urls,
            }
          : null,
      );
      invalidateGroceryOfflineCaches();
      setPhotoPreviewIndex((prev) => Math.max(0, Math.min(prev, urls.length - 1)));
      loadAllData(
        activePhotoTarget.type === "purchase"
          ? "purchases"
          : activePhotoTarget.type === "inventory"
          ? "inventory"
          : "meta"
      );
    } catch (err: unknown) {
      setPhotoErrorMessage(err instanceof Error ? err.message : "Failed to delete photo");
    } finally {
      setPhotoActionLoading(false);
    }
  };

  const loadAllDataRef = useRef(loadAllData);
  loadAllDataRef.current = loadAllData;

  useEffect(() => {
    loadAllDataRef.current("all").catch(() => {});
    const onGlobalRefresh = () => {
      loadAllDataRef.current("all").catch(() => {});
    };
    window.addEventListener("grocery:refresh", onGlobalRefresh);
    return () => {
      window.removeEventListener("grocery:refresh", onGlobalRefresh);
      Object.values(loadAbortByScopeRef.current).forEach((c) => c.abort());
    };
  }, [GROCERY_BRANCH_ID, session?.access_token]);

  // Reset pagination when searching
  useEffect(() => {
    setInventoryPage(1);
  }, [inventorySearch, inventoryCategory, inventoryStatusFilter]);

  useEffect(() => {
    setSalesPage(1);
  }, [salesSearch, salesPaymentFilter, salesDateMode, salesSingleDate, salesStartDate, salesEndDate]);

  useEffect(() => {
    setPurchasesPage(1);
  }, [purchasesSearch, purchasesDateMode, purchasesSingleDate, purchasesStartDate, purchasesEndDate]);

  useEffect(() => {
    setMovementsPage(1);
  }, [movementsSearch, movementsDateMode, movementsSingleDate, movementsStartDate, movementsEndDate]);

  // Quick lookup maps and selection sets for O(1) rendering
  const productMap = useMemo(() => {
    const map = new Map<number, ProductMeta>();
    products.forEach((p) => map.set(p.id, p));
    return map;
  }, [products]);

  const purchaseByIdMap = useMemo(() => {
    const map = new Map<number, PurchaseHistoryItem>();
    purchasesHistory.forEach((p) => map.set(p.id, p));
    return map;
  }, [purchasesHistory]);

  const saleByIdMap = useMemo(() => {
    const map = new Map<number, SaleHistoryItem>();
    salesHistory.forEach((s) => map.set(s.id, s));
    return map;
  }, [salesHistory]);

  const selectedProductIdSet = useMemo(() => new Set(selectedProductIds), [selectedProductIds]);
  const selectedPurchaseIdSet = useMemo(() => new Set(selectedPurchaseIds), [selectedPurchaseIds]);
  const selectedSaleIdSet = useMemo(() => new Set(selectedSaleIds), [selectedSaleIds]);

  const invMap = useMemo(() => {
    const map = new Map<number, InventoryItem>();
    inventory.forEach((item) => map.set(item.product_id, item));
    return map;
  }, [inventory]);

  // Dynamic Payment Method Options derived strictly from DB and Transaction History
  const allSalesPaymentOptions = useMemo(() => {
    const set = new Set<string>();
    (paymentMethods || []).forEach((pm) => {
      if (pm.name && pm.name.trim() && pm.is_active !== false) {
        set.add(pm.name.trim());
      }
    });
    salesHistory.forEach((s) => {
      if (s.payment_method && s.payment_method.trim()) {
        set.add(s.payment_method.trim());
      }
    });
    if (set.size === 0) set.add("Cash");
    return Array.from(set);
  }, [paymentMethods, salesHistory]);

  const categorySuggestions = useMemo(() => {
    return categories.map((c) => ({
      id: c.id,
      label: c.name,
    }));
  }, [categories]);

  // Filtered & Paginated Lists for Unified Inventory & Products Spreadsheet Table
  const filteredInventory = useMemo(() => {
    const q = inventorySearch.toLowerCase();
    const todayStr = getLocalTodayString();
    return inventory.filter((item) => {
      const matchesSearch =
        item.product_name.toLowerCase().includes(q) ||
        (item.stock_code && item.stock_code.toLowerCase().includes(q)) ||
        (item.category_name && item.category_name.toLowerCase().includes(q)) ||
        (item.supplier_name && item.supplier_name.toLowerCase().includes(q));
      const matchesCat =
        inventoryCategory === "ALL" || (item.category_name || "General") === inventoryCategory;
      if (!matchesSearch || !matchesCat) return false;
      if (inventoryStatusFilter === "ALL") return true;

      const u = Math.max(1, item.pieces_per_box || 1);
      const totalUnits = item.boxes_in_stock * u + item.pieces_in_stock;
      if (inventoryStatusFilter === "OUT") return totalUnits <= 0;
      if (inventoryStatusFilter === "LOW") return totalUnits > 0 && isLowStockItem(totalUnits, u, LOW_STOCK_BOX_THRESHOLD);
      if (inventoryStatusFilter === "EXPIRING" || inventoryStatusFilter === "EXPIRED") {
        const exp = getExpiryStatus(item.expire_date, EXPIRING_SOON_DAYS, todayStr);
        return inventoryStatusFilter === "EXPIRED" ? exp.status === "expired" : exp.status === "soon";
      }
      return true;
    });
  }, [inventory, inventorySearch, inventoryCategory, inventoryStatusFilter]);

  const pagedInventory = useMemo(() => {
    const start = (inventoryPage - 1) * PAGE_SIZE;
    return filteredInventory.slice(start, start + PAGE_SIZE);
  }, [filteredInventory, inventoryPage]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(filteredInventory.length / PAGE_SIZE));
    if (inventoryPage > maxPage) {
      setInventoryPage(maxPage);
    }
  }, [filteredInventory.length, inventoryPage]);

  useEffect(() => {
    const activeIds = new Set(products.map((p) => p.id));
    setSelectedProductIds((prev) => {
      const next = prev.filter((id) => activeIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [products]);

  const inventoryTotals = useMemo(() => {
    let boxes = 0;
    let pieces = 0;
    let val = 0;
    filteredInventory.forEach((item) => {
      boxes += item.boxes_in_stock;
      pieces += item.pieces_in_stock;
      val += Number(item.total_stock_value || 0);
    });
    return { boxes, pieces, val };
  }, [filteredInventory]);

  const inventorySummary = useMemo(() => {
    const todayStr = getLocalTodayString();
    let low = 0;
    let out = 0;
    let expiring = 0;
    let expired = 0;
    let totalValue = 0;
    const categoryCounts = new Map<string, number>();

    inventory.forEach((item) => {
      const cat = item.category_name || "General";
      categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1);
      totalValue += Number(item.total_stock_value || 0);
      const u = Math.max(1, item.pieces_per_box || 1);
      const totalUnits = item.boxes_in_stock * u + item.pieces_in_stock;
      if (totalUnits <= 0) {
        out += 1;
      } else if (isLowStockItem(totalUnits, u, LOW_STOCK_BOX_THRESHOLD)) {
        low += 1;
      }
      const exp = getExpiryStatus(item.expire_date, EXPIRING_SOON_DAYS, todayStr);
      if (exp.status === "expired") expired += 1;
      else if (exp.status === "soon") expiring += 1;
    });

    return {
      total: inventory.length,
      low,
      out,
      expiring,
      expired,
      totalValue,
      categoryCounts,
    };
  }, [inventory]);

  const filteredSales = useMemo(() => {
    const today = getTodayDateStr();
    const q = salesSearch.toLowerCase();
    return salesHistory.filter((s) => {
      const saleNo = (s.sale_order_no || formatGrocerySaleNo(s.id, s.sale_date || s.created_at)).toLowerCase();
      const fallbackSaleNo = formatGrocerySaleNo(s.id, s.sale_date || s.created_at).toLowerCase();
      const matchesSearch =
        !q ||
        saleNo.includes(q) ||
        fallbackSaleNo.includes(q) ||
        s.product_name.toLowerCase().includes(q) ||
        (s.customer_name && s.customer_name.toLowerCase().includes(q)) ||
        (s.stock_code && s.stock_code.toLowerCase().includes(q)) ||
        (s.category_name && s.category_name.toLowerCase().includes(q));

      const matchesPayment =
        salesPaymentFilter === "ALL" ||
        (s.payment_method || "Cash").toLowerCase() === salesPaymentFilter.toLowerCase();

      const saleDate = extractDateOnly(s.sale_date || s.created_at);
      let matchesDate = true;
      if (salesDateMode === "TODAY") {
        matchesDate = saleDate === today;
      } else if (salesDateMode === "SINGLE") {
        matchesDate = !salesSingleDate || saleDate === salesSingleDate;
      } else if (salesDateMode === "RANGE") {
        if (salesStartDate && saleDate < salesStartDate) matchesDate = false;
        if (salesEndDate && saleDate > salesEndDate) matchesDate = false;
      }

      return matchesSearch && matchesPayment && matchesDate;
    });
  }, [salesHistory, salesSearch, salesPaymentFilter, salesDateMode, salesSingleDate, salesStartDate, salesEndDate]);

  const groupedSales = useMemo(() => groupSalesHistory(filteredSales), [filteredSales]);

  const pagedGroupedSales = useMemo(() => {
    const start = (salesPage - 1) * PAGE_SIZE;
    return groupedSales.slice(start, start + PAGE_SIZE);
  }, [groupedSales, salesPage]);

  const pagedDateGroupedSales = useMemo(() => {
    const map = new Map<string, typeof pagedGroupedSales>();
    pagedGroupedSales.forEach((g) => {
      const d = extractDateOnly(g.saleDate || g.createdAt) || "Unknown Date";
      if (!map.has(d)) map.set(d, []);
      map.get(d)!.push(g);
    });
    return Array.from(map.entries()).map(([date, orders]) => ({
      date,
      orders,
    }));
  }, [pagedGroupedSales]);

  const salesTotals = useMemo(() => {
    let totalBoxesSold = 0;
    let totalPiecesSold = 0;
    let totalBoxAmount = 0;
    let totalPieceAmount = 0;
    let totalBill = 0;
    let paid = 0;
    let debt = 0;
    let profit = 0;
    filteredSales.forEach((s) => {
      totalBoxesSold += s.boxes_sold;
      totalPiecesSold += s.pieces_sold;
      totalBoxAmount += s.boxes_sold * s.price_per_box;
      totalPieceAmount += s.pieces_sold * s.price_per_piece;
      totalBill += s.total_amount;
      paid += s.paid_amount;
      debt += s.debt_amount;
      profit += s.profit;
    });
    return {
      totalBoxesSold,
      totalPiecesSold,
      totalBoxAmount,
      totalPieceAmount,
      totalBill,
      paid,
      debt,
      profit,
    };
  }, [filteredSales]);

  const filteredPurchases = useMemo(() => {
    const today = getTodayDateStr();
    const q = purchasesSearch.toLowerCase();
    return purchasesHistory.filter((p) => {
      const purNo = (p.purchase_order_no || formatGroceryPurchaseNo(p.id, p.purchase_date || p.created_at)).toLowerCase();
      const fallbackPurNo = formatGroceryPurchaseNo(p.id, p.purchase_date || p.created_at).toLowerCase();
      const matchesSearch =
        !q ||
        purNo.includes(q) ||
        fallbackPurNo.includes(q) ||
        p.product_name.toLowerCase().includes(q) ||
        (p.stock_code && p.stock_code.toLowerCase().includes(q)) ||
        (p.category_name && p.category_name.toLowerCase().includes(q)) ||
        (p.supplier_name && p.supplier_name.toLowerCase().includes(q));

      const purDate = extractDateOnly(p.purchase_date || p.created_at);
      let matchesDate = true;
      if (purchasesDateMode === "TODAY") {
        matchesDate = purDate === today;
      } else if (purchasesDateMode === "SINGLE") {
        matchesDate = !purchasesSingleDate || purDate === purchasesSingleDate;
      } else if (purchasesDateMode === "RANGE") {
        if (purchasesStartDate && purDate < purchasesStartDate) matchesDate = false;
        if (purchasesEndDate && purDate > purchasesEndDate) matchesDate = false;
      }

      return matchesSearch && matchesDate;
    });
  }, [purchasesHistory, purchasesSearch, purchasesDateMode, purchasesSingleDate, purchasesStartDate, purchasesEndDate]);

  const groupedPurchases = useMemo(() => groupPurchasesHistory(filteredPurchases), [filteredPurchases]);

  useEffect(() => {
    if (inspectedSaleId === null) { setSaleInspector(null); return; }
    const selected = salesHistory.find((row) => row.id === inspectedSaleId);
    if (!selected) { setSaleInspector({ id: inspectedSaleId, error: "This sale is no longer in history. Refresh and try again." }); return; }
    let cancelled = false;
    setSaleInspector({ id: inspectedSaleId });
    if (!selected.sale_order_no) {
      setSaleInspector({ id: inspectedSaleId, error: "This older sale has no verified order number. Its complete summary is unavailable." });
      return;
    }
    fetchCompleteSaleOrder<SaleHistoryItem>(session, GROCERY_BRANCH_ID, selected.sale_order_no, selected.order_id)
      .then((rows) => { if (!cancelled) setSaleInspector({ id: inspectedSaleId, rows }); })
      .catch((error) => { if (!cancelled) setSaleInspector({ id: inspectedSaleId, error: error instanceof Error ? error.message : "Could not load the complete sale order. Close and try again." }); });
    return () => { cancelled = true; };
  }, [inspectedSaleId, salesHistory, GROCERY_BRANCH_ID, session]);

  useEffect(() => {
    if (inspectedPurchaseId === null) { setPurchaseInspector(null); return; }
    const selected = purchasesHistory.find((row) => row.id === inspectedPurchaseId);
    if (!selected) { setPurchaseInspector({ id: inspectedPurchaseId, error: "This Stock In is no longer in history. Refresh and try again." }); return; }
    let cancelled = false;
    setPurchaseInspector({ id: inspectedPurchaseId });
    if (!selected.purchase_order_no) {
      setPurchaseInspector({ id: inspectedPurchaseId, error: "This older Stock In has no verified order number. Its complete summary is unavailable." });
      return;
    }
    fetchCompletePurchaseOrder<PurchaseHistoryItem>(session, GROCERY_BRANCH_ID, selected.purchase_order_no, selected.order_id)
      .then((rows) => { if (!cancelled) setPurchaseInspector({ id: inspectedPurchaseId, rows }); })
      .catch((error) => { if (!cancelled) setPurchaseInspector({ id: inspectedPurchaseId, error: error instanceof Error ? error.message : "Could not load the complete Stock In order. Close and try again." }); });
    return () => { cancelled = true; };
  }, [inspectedPurchaseId, purchasesHistory, GROCERY_BRANCH_ID, session]);

  const pagedGroupedPurchases = useMemo(() => {
    const start = (purchasesPage - 1) * PAGE_SIZE;
    return groupedPurchases.slice(start, start + PAGE_SIZE);
  }, [groupedPurchases, purchasesPage]);

  const pagedDateGroupedPurchases = useMemo(() => {
    const map = new Map<string, typeof pagedGroupedPurchases>();
    pagedGroupedPurchases.forEach((g) => {
      const d = extractDateOnly(g.purchaseDate || g.createdAt) || "Unknown Date";
      if (!map.has(d)) map.set(d, []);
      map.get(d)!.push(g);
    });
    return Array.from(map.entries()).map(([date, orders]) => ({
      date,
      orders,
    }));
  }, [pagedGroupedPurchases]);

  const purchasesTotals = useMemo(() => {
    let boxes = 0;
    let pieces = 0;
    let boxGoodsCost = 0;
    let pieceGoodsCost = 0;
    let goodsCost = 0;
    let shippingCost = 0;
    let totalCost = 0;
    filteredPurchases.forEach((p) => {
      boxes += p.boxes_qty;
      pieces += p.pieces_qty;
      const bpPiece = p.price_per_piece != null ? p.price_per_piece : (p.pieces_per_box > 0 ? p.price_per_box / p.pieces_per_box : 0);
      boxGoodsCost += p.boxes_qty * p.price_per_box;
      pieceGoodsCost += p.pieces_qty * bpPiece;
      goodsCost += getPurchaseGoodsAmount(p);
      shippingCost += (p.freight_total || 0);
      totalCost += (p.total_landed_cost || 0);
    });
    return { boxes, pieces, boxGoodsCost, pieceGoodsCost, goodsCost, shippingCost, totalCost };
  }, [filteredPurchases]);

  const inspectedProductDetails = useMemo(() => {
    if (inspectedProductId === null) return null;
    const inspectedItem = invMap.get(inspectedProductId) || null;
    if (!inspectedItem) return null;
    return {
      inspectedItem,
      itemPurchases: purchasesHistory.filter((p) => p.product_id === inspectedProductId),
      itemSales: salesHistory.filter((s) => s.product_id === inspectedProductId),
      itemMovements: movements.filter((m) => m.product_id === inspectedProductId),
    };
  }, [inspectedProductId, invMap, purchasesHistory, salesHistory, movements]);

  const getMovementRef = useCallback(
    (m: MovementItem) => getMovementReferenceInfo(m, purchaseByIdMap, saleByIdMap),
    [purchaseByIdMap, saleByIdMap]
  );

  const filteredMovements = useMemo(() => {
    const today = getTodayDateStr();
    const q = movementsSearch.toLowerCase();
    return movements.filter((m) => {
      const refInfo = getMovementRef(m);
      const refNoStr =
        m.ref_type === "PURCHASE" || m.ref_type === "PURCHASE_EDIT" || m.ref_type === "PURCHASE_CANCEL"
          ? formatGroceryPurchaseNo(m.ref_id, m.created_at)
          : m.ref_type === "SALE" || m.ref_type === "SALE_VOID"
          ? formatGrocerySaleNo(m.ref_id, m.created_at)
          : `ADJ-${String(m.ref_id).padStart(4, "0")}`;

      const matchesSearch =
        !q ||
        refInfo.refNo.toLowerCase().includes(q) ||
        refNoStr.toLowerCase().includes(q) ||
        m.product_name.toLowerCase().includes(q) ||
        (m.stock_code && m.stock_code.toLowerCase().includes(q)) ||
        (m.category_name && m.category_name.toLowerCase().includes(q)) ||
        m.ref_type.toLowerCase().includes(q);

      const mDate = extractDateOnly(m.created_at);
      let matchesDate = true;
      if (movementsDateMode === "TODAY") {
        matchesDate = mDate === today;
      } else if (movementsDateMode === "SINGLE") {
        matchesDate = !movementsSingleDate || mDate === movementsSingleDate;
      } else if (movementsDateMode === "RANGE") {
        if (movementsStartDate && mDate < movementsStartDate) matchesDate = false;
        if (movementsEndDate && mDate > movementsEndDate) matchesDate = false;
      }

      return matchesSearch && matchesDate;
    });
  }, [movements, movementsSearch, movementsDateMode, movementsSingleDate, movementsStartDate, movementsEndDate]);

  const groupedMovements = useMemo(() => {
    const map = new Map<
      string,
      {
        transactionKey: string;
        refNo: string;
        refType: string;
        createdAt: string;
        partner: string;
        items: MovementItem[];
        ids: number[];
        totalBoxesChange: number;
        totalPiecesChange: number;
        netQtyChange: number;
      }
    >();

    filteredMovements.forEach((m) => {
      const refInfo = getMovementRef(m);
      const key = `${m.ref_type}-${refInfo.refNo}-${extractDateOnly(m.created_at)}`;
      if (!map.has(key)) {
        map.set(key, {
          transactionKey: key,
          refNo: refInfo.refNo,
          refType: m.ref_type,
          createdAt: m.created_at,
          partner: refInfo.relatedText,
          items: [],
          ids: [],
          totalBoxesChange: 0,
          totalPiecesChange: 0,
          netQtyChange: 0,
        });
      }
      const g = map.get(key)!;
      g.items.push(m);
      g.ids.push(m.id);
      g.netQtyChange += m.qty_change;
      const u = m.units_per_box || 1;
      const boxes = Math.trunc(m.qty_change / u);
      const pieces = m.qty_change % u;
      g.totalBoxesChange += boxes;
      g.totalPiecesChange += pieces;
    });

    return Array.from(map.values());
  }, [filteredMovements, getMovementRef]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(groupedSales.length / PAGE_SIZE));
    if (salesPage > maxPage) setSalesPage(maxPage);
  }, [groupedSales.length, salesPage]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(groupedPurchases.length / PAGE_SIZE));
    if (purchasesPage > maxPage) setPurchasesPage(maxPage);
  }, [groupedPurchases.length, purchasesPage]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(groupedMovements.length / PAGE_SIZE));
    if (movementsPage > maxPage) setMovementsPage(maxPage);
  }, [groupedMovements.length, movementsPage]);

  useEffect(() => {
    const activeSaleIds = new Set(salesHistory.map((s) => s.id));
    setSelectedSaleIds((prev) => {
      const next = prev.filter((id) => activeSaleIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [salesHistory]);

  useEffect(() => {
    const activePurchaseIds = new Set(purchasesHistory.map((p) => p.id));
    setSelectedPurchaseIds((prev) => {
      const next = prev.filter((id) => activePurchaseIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [purchasesHistory]);

  const pagedGroupedMovements = useMemo(() => {
    const start = (movementsPage - 1) * PAGE_SIZE;
    return groupedMovements.slice(start, start + PAGE_SIZE);
  }, [groupedMovements, movementsPage]);

  const pagedDateGroupedMovements = useMemo(() => {
    const map = new Map<string, typeof pagedGroupedMovements>();
    pagedGroupedMovements.forEach((g) => {
      const d = extractDateOnly(g.createdAt) || "Unknown Date";
      if (!map.has(d)) map.set(d, []);
      map.get(d)!.push(g);
    });
    return Array.from(map.entries()).map(([date, transactions]) => ({
      date,
      transactions,
    }));
  }, [pagedGroupedMovements]);

  const nextSaleId = useMemo(() => {
    if (!salesHistory || salesHistory.length === 0) return 1;
    const maxId = salesHistory.reduce((max, s) => Math.max(max, s.id || 0), 0);
    return maxId + 1;
  }, [salesHistory]);

  // Cart Calculations (Direct derived synchronization eliminates 1-frame jitter!)
  const cartTotals = useMemo(() => {
    let subtotal = 0;
    let totalPieces = 0;
    cart.forEach((item) => {
      const itemTotal =
        item.boxes_sold * item.price_per_box + item.pieces_sold * item.price_per_piece;
      const piecesCount = item.boxes_sold * item.pieces_per_box + item.pieces_sold;
      subtotal += itemTotal;
      totalPieces += piecesCount;
    });

    const discountAmount =
      posDiscountVal <= 0
        ? 0
        : posDiscountMode === "percent"
        ? Math.round((subtotal * Math.min(100, posDiscountVal)) / 100)
        : Math.min(subtotal, posDiscountVal);

    const totalBill = Math.max(0, subtotal - discountAmount);

    const validation = isPaidManuallyEdited
      ? validateReceivedAmount(paidAmountStr, totalBill)
      : { status: "empty" as const, amount: totalBill };
    const paid =
      validation.status === "empty"
        ? totalBill
        : validation.status === "valid"
        ? validation.amount
        : Math.min(totalBill, Math.max(0, validation.amount));
    const debt =
      validation.status === "valid" || validation.status === "empty"
        ? Math.max(0, totalBill - paid)
        : 0;

    return { subtotal, discountAmount, totalBill, totalPieces, paid, debt };
  }, [cart, isPaidManuallyEdited, paidAmountStr, posDiscountVal, posDiscountMode]);

  // Add Item to Cart (Unrestricted - zero/negative stock permitted)
  const handleAddToCart = (product: ProductMeta, type: "box" | "piece") => {
    const invItem = invMap.get(product.id);
    const stockInPieces = invItem
      ? invItem.boxes_in_stock * invItem.pieces_per_box + invItem.pieces_in_stock
      : 0;

    const boxPrice = product.selling_price_box > 0 ? product.selling_price_box : 0;
    const piecePrice =
      product.selling_price_piece > 0
        ? product.selling_price_piece
        : boxPrice > 0
        ? Math.round(boxPrice / Math.max(1, product.units_per_box))
        : 0;

    setCart((prev) => {
      const idx = prev.findIndex((item) => item.product_id === product.id);
      if (idx >= 0) {
        const item = prev[idx];
        const newBoxes = type === "box" ? item.boxes_sold + 1 : item.boxes_sold;
        const newPieces = type === "piece" ? item.pieces_sold + 1 : item.pieces_sold;
        const updated = [...prev];
        updated[idx] = { ...item, boxes_sold: newBoxes, pieces_sold: newPieces };
        return updated;
      } else {
        const initialBoxes = type === "box" ? 1 : 0;
        const initialPieces = type === "piece" ? 1 : 0;

        return [
          ...prev,
          {
            product_id: product.id,
            product_name: product.name,
            category_name: product.category_name,
            pieces_per_box: product.units_per_box,
            unit_mode: resolveUnitMode(product.unit_mode, product.units_per_box),
            boxes_sold: initialBoxes,
            pieces_sold: initialPieces,
            price_per_box: boxPrice,
            price_per_piece: piecePrice,
            in_stock_pieces: stockInPieces,
            image_url: product.image_url || null,
          },
        ];
      }
    });
  };

  // Stepper change (Unrestricted)
  const handleUpdateCartQty = (
    productId: number,
    field: "boxes_sold" | "pieces_sold",
    delta: number,
  ) => {
    setCart((prev) => {
      return prev
        .map((item) => {
          if (item.product_id !== productId) return item;
          const nextVal = Math.max(0, item[field] + delta);
          return { ...item, [field]: nextVal };
        })
        .filter((item) => item.boxes_sold > 0 || item.pieces_sold > 0);
    });
  };

  // Direct String / Numeric Input Setter for Cart Quantities
  const handleSetCartQty = (
    productId: number,
    field: "boxes_sold" | "pieces_sold",
    rawVal: string,
  ) => {
    const cleaned = rawVal.replace(/\D/g, "");
    const nextVal = cleaned === "" ? 0 : parseInt(cleaned, 10);
    setCart((prev) =>
      prev.map((item) => {
        if (item.product_id !== productId) return item;
        return { ...item, [field]: nextVal };
      }),
    );
  };

  const handleSetExactCash = () => {
    setIsPaidManuallyEdited(false);
    setPaidAmountStr(cartTotals.totalBill > 0 ? cartTotals.totalBill.toString() : "");
  };

  const handleSelectPaymentMethod = (method: string) => {
    setSelectedPaymentMethod(method);
    if (method !== "Cash" && (!paidAmountStr || Number(paidAmountStr) === 0)) {
      setIsPaidManuallyEdited(false);
      setPaidAmountStr(cartTotals.totalBill > 0 ? cartTotals.totalBill.toString() : "");
    }
  };

  const handleAddPaymentMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingPaymentMethod) return;
    const nameClean = newPaymentName.trim();
    if (!nameClean) return;

    setAddingPaymentMethod(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: nameClean }),
      });
      if (res.ok) {
        const created: PaymentMethod = await res.json();
        invalidateGroceryOfflineCaches();
        setPaymentMethods((prev) => {
          if (prev.some((p) => p.name.toLowerCase() === created.name.toLowerCase())) {
            return prev;
          }
          return [...prev, created];
        });
        setSelectedPaymentMethod(created.name);
        setIsAddPaymentModalOpen(false);
        setNewPaymentName("");
        showToast("success", `Payment method "${created.name}" added.`);
      } else {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to add payment method"));
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error creating payment method");
    } finally {
      setAddingPaymentMethod(false);
    }
  };

  // Add Category Handler
  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const cleanName = newCategoryName.trim();
    if (!cleanName) {
      showToast("error", "Category name cannot be empty.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/categories`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: cleanName }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to add category"));
      }
      const created: CategoryMeta = await res.json();
      invalidateGroceryOfflineCaches();
      setCategories((prev) => [...prev, created]);
      if (activeSubSection === "groceryPos" && dataEntryView === "none") {
        setSelectedCategory(created.name);
      }
      setProdFormCatId(created.id);
      setProdFormCatName(created.name);
      setIsAddCategoryModalOpen(false);
      setNewCategoryName("");
      showToast("success", `Category "${created.name}" created successfully.`);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error creating category");
    } finally {
      setSubmitting(false);
    }
  };

  // Upload multiple slip photos for POS checkout
  const handleUploadPosSlipPhotos = async (files: FileList | File[]) => {
    const fileList = Array.from(files);
    if (fileList.length === 0) return;
    setUploadingPosSlip(true);
    try {
      const uploadedUrls: string[] = [];
      for (const file of fileList) {
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch(`${apiBaseUrl}/api/grocery/upload-image?folder=sales`, {
          method: "POST",
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
          body: formData,
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(err, "Failed to upload slip photo"));
        }
        const data = await res.json();
        if (data.url) uploadedUrls.push(data.url);
      }
      setPosSlipPhotos((prev) => [...prev, ...uploadedUrls]);
      showToast("success", `${uploadedUrls.length} slip photo(s) added`);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error uploading slip");
    } finally {
      setUploadingPosSlip(false);
    }
  };

  // Submit Sale Checkout (Batch checkout so all items share a single sale_order_no)
  const handleCheckout = async () => {
    if (submitting || cart.length === 0) return;
    const emptyQty = cart.find((it) => it.boxes_sold <= 0 && it.pieces_sold <= 0);
    if (emptyQty) {
      showToast("error", `Enter at least 1 box or piece for "${emptyQty.product_name}".`);
      return;
    }
    if (isPaidManuallyEdited) {
      const receivedCheck = validateReceivedAmount(paidAmountStr, cartTotals.totalBill);
      if (receivedCheck.status === "invalid") {
        showToast("error", "Enter a valid number for received amount.");
        return;
      }
      if (receivedCheck.status === "negative") {
        showToast("error", "Received amount cannot be negative.");
        return;
      }
      if (receivedCheck.status === "less_than_total") {
        showToast("error", "Received amount is less than total. Collect full amount or click Exact.");
        return;
      }
      if (receivedCheck.status === "exceeds_total") {
        showToast("error", "Received amount cannot exceed total.");
        return;
      }
    }
    const finalCustomerName = customerName.trim();

    setSubmitting(true);
    try {
      const today = getLocalTodayString();
      const effectiveSaleDate = editingPosSaleMeta?.saleDate || today;
      const existingOrderNos = salesHistory
        .map((s) => s.sale_order_no || formatGrocerySaleNo(s.id, s.sale_date || s.created_at))
        .filter(Boolean);
      const computedSaleOrderNo = getNextDailyOrderNo("S", effectiveSaleDate, existingOrderNos);

      const collectedPaid = Math.min(cartTotals.totalBill, cartTotals.paid);
      const itemPaidAmounts = allocateNetItemPaidAmounts(
        collectedPaid,
        cart.map((item) => item.boxes_sold * item.price_per_box + item.pieces_sold * item.price_per_piece),
        cartTotals.discountAmount
      );
      const isEditingRealOrder = Boolean(
        editingPosSaleOrderNo && (!editingPosSaleMeta || !editingPosSaleMeta.isSyntheticOrderNo)
      );
      const saleOrderNoToUse = isEditingRealOrder
        ? editingPosSaleOrderNo!
        : computedSaleOrderNo;

      const batchPayload = {
        branch_id: GROCERY_BRANCH_ID,
        expected_version: editingPosSaleMeta?.orderVersion,
        sale_date: effectiveSaleDate,
        operator_name: session?.user.email || "Cashier",
        customer_name: finalCustomerName || null,
        payment_method: selectedPaymentMethod,
        // New sale numbers are allocated by the server; an existing order keeps its number.
        sale_order_no: isEditingRealOrder ? saleOrderNoToUse : undefined,
        discount_amount: cartTotals.discountAmount,
        image_url: posSlipPhotos[0] || null,
        image_urls: posSlipPhotos,
        items: cart.map((item, idx) => ({
          product_id: item.product_id,
          boxes_sold: item.boxes_sold,
          pieces_sold: item.pieces_sold,
          price_per_box: item.price_per_box,
          price_per_piece: item.price_per_piece,
          paid_amount: itemPaidAmounts[idx] ?? 0,
        })),
      };

      const posSubmitKey = getSubmissionIdempotencyKey(posSubmitKeyRef, {
        mode: isEditingRealOrder ? `PUT:${saleOrderNoToUse}` : "POST",
        batchPayload,
      });
      const res = await fetch(
        isEditingRealOrder
          ? editingPosSaleMeta?.orderId
            ? `${apiBaseUrl}/api/grocery/sale-order/${editingPosSaleMeta.orderId}`
            : `${apiBaseUrl}/api/grocery/sales/batch/${encodeURIComponent(saleOrderNoToUse)}`
          : `${apiBaseUrl}/api/grocery/sales/batch`,
        {
          method: isEditingRealOrder ? "PUT" : "POST",
          headers: { ...headers, "Idempotency-Key": posSubmitKey },
          body: JSON.stringify(batchPayload),
        }
      );

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(errData, "Sale error during batch checkout"));
      }
      posSubmitKeyRef.current = null;
      if (!isEditingRealOrder && editingPosSaleMeta && editingPosSaleMeta.ids.length > 0) {
        const delRes = await fetch(`${apiBaseUrl}/api/grocery/sales/batch-delete`, {
          method: "POST",
          headers,
          body: JSON.stringify({ ids: editingPosSaleMeta.ids, force: true }),
        });
        if (!delRes.ok) {
          const delErr = await delRes.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(delErr, "New order saved, but failed to remove legacy sale rows"));
        }
      }
      invalidateGroceryOfflineCaches();
      setEditingPosSaleOrderNo(null);
      setEditingPosSaleMeta(null);

      const resData = await res.json().catch(() => ({}));
      const assignedSaleOrderNo = resData.sale_order_no || saleOrderNoToUse;

      const receiptItems = cart.map((i) => ({
        name: i.product_name,
        boxes: i.boxes_sold,
        pieces: i.pieces_sold,
        total: i.boxes_sold * i.price_per_box + i.pieces_sold * i.price_per_piece,
      }));

      const receiptData: ReceiptShareData = {
        branchName: "Demo Grocery",
        saleNo: assignedSaleOrderNo,
        orderDate: effectiveSaleDate,
        orderTime: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        customer: finalCustomerName || "Walk-in Customer",
        paymentMethod: selectedPaymentMethod,
        items: receiptItems,
        subtotal: cartTotals.subtotal,
        discount: cartTotals.discountAmount,
        total: cartTotals.totalBill,
        cashReceived: cartTotals.paid,
        debt: cartTotals.debt,
      };

      setCompletedReceiptData(receiptData);
      setRecentCompletedOrder({
        orderNo: assignedSaleOrderNo,
        time: new Date().toLocaleTimeString(),
        items: [...cart],
        total: cartTotals.totalBill,
        paid: collectedPaid,
        debt: cartTotals.debt,
        customer: finalCustomerName || "Walk-in Customer",
        paymentMethod: selectedPaymentMethod,
      });

      showToast(
        "success",
        `Sale recorded (${assignedSaleOrderNo}). Total: ${formatMoneyKs(cartTotals.totalBill)} via ${selectedPaymentMethod}`,
      );

      setCart([]);
      setPosSlipPhotos([]);
      setCustomerName("");
      setIsPaidManuallyEdited(false);
      setPaidAmountStr("");
      setPosDiscountVal(0);
      setPosDiscountMode("amount");
      loadAllData("sales");
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : "Checkout error occurred";
      showToast("error", errMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenCreatePurchase = () => {
    setEditingStockInOrder(null);
    setDataEntryView("newPurchase");
  };

  // Stock Code & Product Management Handlers
  const fetchNextStockCode = async (): Promise<string> => {
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/next-stock-code`, { headers });
      if (res.ok) {
        const data = await res.json();
        if (data.next_stock_code) return data.next_stock_code;
        if (data.next_code) return data.next_code;
      }
    } catch {
      // fallback to client-side derivation
    }
    return getNextStockCode(products);
  };

  const handleOpenCreateProduct = async () => {
    setEditingProduct(null);
    setProdFormName("");
    const nextCode = await fetchNextStockCode();
    setProdFormSku(nextCode);
    const firstCat = categories[0];
    setProdFormCatId(firstCat?.id ?? null);
    setProdFormCatName(firstCat?.name || "");
    setProdFormUnitMode("PIECE");
    setProdFormUnitsPerBoxStr("1");
    setProdFormBuyingBoxStr("0");
    setProdFormBuyingPieceStr("0");
    setProdFormBuyingInitialPiece(0);
    setProdFormStockVersion(0);
    setProdFormStockStartUnits(0);
    setProdFormCountStartedAt(null);
    setProdStockConflict(null);
    setProdFormSellingBoxStr("0");
    setProdFormSellingPieceStr("0");
    setProdFormBoxesOnHandStr("0");
    setProdFormPiecesOnHandStr("0");
    setProdFormMfgDate("");
    setProdFormExpDate("");
    setProdExistingPhotoUrls([]);
    clearPendingProdPhotos();
    prodBuyPieceAutoRef.current = true;
    prodSellPieceAutoRef.current = true;
    setDataEntryView("newProduct");
  };

  const handleOpenEditProduct = (prod: ProductMeta) => {
    setEditingProduct(prod);
    setProdFormName(prod.name);
    setProdFormSku(prod.sku_code || "");
    const cat = categories.find((c) => c.id === prod.category_id);
    setProdFormCatId(prod.category_id ?? null);
    setProdFormCatName(cat ? cat.name : (prod.category_name || ""));
    const inv = invMap.get(prod.id);
    const initBuyBox = inv?.buying_price_box ? Number(inv.buying_price_box) : 0;
    const initBuyPiece = inv?.buying_price_piece ? Number(inv.buying_price_piece) : 0;
    const mode = resolveUnitMode(prod.unit_mode, prod.units_per_box);
    setProdFormUnitMode(mode);
    setProdFormUnitsPerBoxStr(mode === "BOTH" ? prod.units_per_box.toString() : "1");
    setProdFormBuyingBoxStr(initBuyBox > 0 ? String(initBuyBox) : "0");
    setProdFormBuyingPieceStr(initBuyPiece > 0 ? String(initBuyPiece) : "0");
    setProdFormBuyingInitialPiece(initBuyPiece);
    const invU = Math.max(1, prod.units_per_box || 1);
    setProdFormStockVersion(inv?.inventory_version ?? 0);
    setProdFormStockStartUnits(
      mode === "BOX"
        ? (inv?.boxes_in_stock ?? 0)
        : mode === "PIECE"
        ? (inv?.pieces_in_stock ?? 0)
        : ((inv?.boxes_in_stock ?? 0) * invU) + (inv?.pieces_in_stock ?? 0)
    );
    setProdFormCountStartedAt(new Date().toISOString());
    setProdStockConflict(null);
    setProdFormSellingBoxStr(prod.selling_price_box.toString());
    setProdFormSellingPieceStr(prod.selling_price_piece.toString());
    setProdFormBoxesOnHandStr(String(inv?.boxes_in_stock ?? 0));
    setProdFormPiecesOnHandStr(String(inv?.pieces_in_stock ?? 0));
    setProdFormMfgDate(inv?.manufacture_date ? String(inv.manufacture_date).slice(0, 10) : "");
    setProdFormExpDate(inv?.expire_date ? String(inv.expire_date).slice(0, 10) : "");
    setProdExistingPhotoUrls(
      prod.image_urls && prod.image_urls.length > 0
        ? prod.image_urls
        : prod.image_url
        ? [prod.image_url]
        : [],
    );
    clearPendingProdPhotos();
    prodBuyPieceAutoRef.current = initBuyPiece === 0;
    prodSellPieceAutoRef.current = Number(prod.selling_price_piece || 0) === 0;
    setDataEntryView("newProduct");
  };

  const handleSaveProduct = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (submitting) return;
    if (!prodFormName.trim()) {
      showToast("error", "Product name is required.");
      return;
    }
    const parsedUnits = prodFormUnitMode === "BOTH"
      ? parseInt(prodFormUnitsPerBoxStr.replace(/,/g, ""), 10)
      : 1;
    if (prodFormUnitMode === "BOTH" && (isNaN(parsedUnits) || parsedUnits < 2)) {
      showToast("error", "Box & Pcs mode requires Pcs / Box to be at least 2.");
      return;
    }
    if (isNaN(parsedUnits) || parsedUnits < 1) {
      showToast("error", "Pcs / Box must be at least 1.");
      return;
    }
    const rawBuyBox = parseFloat(prodFormBuyingBoxStr.replace(/,/g, "") || "0");
    const rawBuyPiece = parseFloat(prodFormBuyingPieceStr.replace(/,/g, "") || "0");
    const parsedBuyBox = prodFormUnitMode === "PIECE" ? rawBuyPiece : rawBuyBox;
    const parsedBuyPiece = prodFormUnitMode === "BOX" ? rawBuyBox : rawBuyPiece;
    if (isNaN(parsedBuyBox) || parsedBuyBox < 0 || isNaN(parsedBuyPiece) || parsedBuyPiece < 0) {
      showToast("error", "Buying prices cannot be negative.");
      return;
    }
    const rawSellBox = parseFloat(prodFormSellingBoxStr.replace(/,/g, "") || "0");
    const rawSellPiece = parseFloat(prodFormSellingPieceStr.replace(/,/g, "") || "0");
    const parsedSellBox = prodFormUnitMode === "PIECE" ? 0 : rawSellBox;
    const parsedSellPiece = prodFormUnitMode === "BOX" ? 0 : rawSellPiece;
    if (isNaN(parsedSellBox) || parsedSellBox < 0 || isNaN(parsedSellPiece) || parsedSellPiece < 0) {
      showToast("error", "Selling prices cannot be negative.");
      return;
    }
    const rawBoxes = parseInt(prodFormBoxesOnHandStr.replace(/,/g, "") || "0", 10);
    const rawPieces = parseInt(prodFormPiecesOnHandStr.replace(/,/g, "") || "0", 10);
    const parsedBoxes = prodFormUnitMode === "PIECE" ? 0 : rawBoxes;
    const parsedPieces = prodFormUnitMode === "BOX" ? 0 : rawPieces;
    if (isNaN(parsedBoxes) || parsedBoxes < 0 || isNaN(parsedPieces) || parsedPieces < 0) {
      showToast("error", "On-hand stock quantities cannot be negative.");
      return;
    }
    if (prodFormMfgDate && prodFormExpDate && prodFormExpDate < prodFormMfgDate) {
      showToast("error", "Expiry date must be on or after manufacture date.");
      return;
    }
    setSubmitting(true);
    let createdOrUpdatedProduct: ProductMeta | null = editingProduct;
    let savedCatalogInDb = false;
    try {
      let finalCatId = prodFormCatId;
      if (!finalCatId && prodFormCatName.trim()) {
        const match = categories.find((c) => c.name.toLowerCase() === prodFormCatName.trim().toLowerCase());
        if (match) {
          finalCatId = match.id;
        } else {
          const catRes = await fetch(`${apiBaseUrl}/api/grocery/categories`, {
            method: "POST",
            headers,
            body: JSON.stringify({ name: prodFormCatName.trim() }),
          });
          if (!catRes.ok) {
            const catErr = await catRes.json().catch(() => ({}));
            throw new Error(extractGroceryErrorMessage(catErr, "Failed to create category"));
          }
          const newCat = await catRes.json();
          finalCatId = newCat.id;
          setCategories((prev) => [...prev, newCat]);
        }
      }

      const payload: Record<string, unknown> = {
        name: prodFormName.trim(),
        category_id: finalCatId,
        sku_code: prodFormSku.trim() || null,
        unit_mode: prodFormUnitMode,
        units_per_box: parsedUnits,
        selling_price_box: parsedSellBox,
        selling_price_piece: parsedSellPiece,
      };
      if (editingProduct) {
        payload.image_urls = prodExistingPhotoUrls;
        payload.image_url = prodExistingPhotoUrls[0] || null;
        if (editingProduct.version !== undefined) {
          payload.expected_version = editingProduct.version;
        }
      }

      const url = editingProduct
        ? `${apiBaseUrl}/api/grocery/products/${editingProduct.id}`
        : `${apiBaseUrl}/api/grocery/products`;
      const method = editingProduct ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers,
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 409 && err.detail?.code === "ARCHIVED_PRODUCT_EXISTS") {
          setArchivedPromptProduct(err.detail.archived_product);
          return;
        }
        if (err.detail?.code === "DUPLICATE_PRODUCT_NAME") {
          throw new Error(`Product "${payload.name}" already exists.`);
        }
        throw new Error(extractGroceryErrorMessage(err, "Failed to save product"));
      }

      const savedProd: ProductMeta = await res.json();
      createdOrUpdatedProduct = savedProd;
      savedCatalogInDb = true;
      if (!editingProduct) {
        setEditingProduct(savedProd);
      }
      const targetProdId = savedProd.id;

      // Save or adjust on-hand stock & initial/updated buying cost directly from Add / Edit Product (matching Mobile)
      const prevInv = editingProduct ? invMap.get(editingProduct.id) : undefined;
      const targetUnits = parsedBoxes * parsedUnits + parsedPieces;
      const computedCostPerPiece =
        parsedBuyPiece > 0
          ? parsedBuyPiece
          : parsedBuyBox > 0
          ? Math.round((parsedBuyBox / parsedUnits) * 10000) / 10000
          : 0;
      const stockChanged = editingProduct
        ? parsedBoxes !== (prevInv?.boxes_in_stock ?? 0) ||
          parsedPieces !== (prevInv?.pieces_in_stock ?? 0)
        : targetUnits > 0;
      const buyingPriceChanged = editingProduct
        ? Math.abs(computedCostPerPiece - prodFormBuyingInitialPiece) > 0.0001
        : computedCostPerPiece > 0;

      if (isAdminUser && targetProdId && (stockChanged || buyingPriceChanged)) {
        const adjPayload: Record<string, unknown> = {
          branch_id: GROCERY_BRANCH_ID,
          product_id: targetProdId,
          adjusted_units: targetUnits,
          reason: editingProduct ? "Stock Count Audit" : "Initial Stock",
          operator_name: session?.user?.email || "Manager",
          expected_version: prodFormStockVersion,
          count_started_at: prodFormCountStartedAt,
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
          const adjErr = await adjRes.json().catch(() => ({}));
          if (adjRes.status === 409) {
            const parsed = parseStockConflict(adjErr, prodFormStockStartUnits);
            if (parsed) setProdStockConflict(parsed);
          }
          throw new Error(extractGroceryErrorMessage(adjErr, "Failed to adjust inventory stock"));
        }
        adjustKeyRef.current = null;
        setProdStockConflict(null);
      }

      // Save or clear manual MFG & EXP dates without creating a stock adjustment movement
      const prevMfg = prevInv?.manufacture_date ? String(prevInv.manufacture_date).slice(0, 10) : "";
      const prevExp = prevInv?.expire_date ? String(prevInv.expire_date).slice(0, 10) : "";
      if (targetProdId && (prodFormMfgDate !== prevMfg || prodFormExpDate !== prevExp)) {
        const dateRes = await fetch(`${apiBaseUrl}/api/grocery/inventory/dates`, {
          method: "PUT",
          headers,
          body: JSON.stringify({
            branch_id: GROCERY_BRANCH_ID,
            product_id: targetProdId,
            manufacture_date: prodFormMfgDate || null,
            expire_date: prodFormExpDate || null,
          }),
        });
        if (!dateRes.ok) {
          const dateErr = await dateRes.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(dateErr, "Failed to update manufacture/expire dates"));
        }
      }

      // Upload pending product images
      let photoWarning = false;
      if (prodPendingPhotos.length > 0 && targetProdId) {
        for (const item of prodPendingPhotos) {
          try {
            const formData = new FormData();
            formData.append("file", item.file);
            const imgRes = await fetch(`${apiBaseUrl}/api/grocery/products/${targetProdId}/images`, {
              method: "POST",
              headers: session ? { Authorization: `Bearer ${session.access_token}` } : {},
              body: formData,
            });
            if (!imgRes.ok) {
              photoWarning = true;
            }
          } catch {
            photoWarning = true;
          }
        }
      }

      invalidateGroceryOfflineCaches();
      if (photoWarning) {
        showToast("info", "Product saved, but photo upload failed.");
      } else {
        showToast(
          "success",
          editingProduct ? "Product updated successfully." : "Product created successfully.",
        );
      }
      setDataEntryView("none");
      setEditingProduct(null);
      setProdExistingPhotoUrls([]);
      clearPendingProdPhotos();
      loadAllData("inventory");
    } catch (err: unknown) {
      if (savedCatalogInDb && createdOrUpdatedProduct) {
        invalidateGroceryOfflineCaches();
        loadAllData("inventory");
      }
      showToast("error", err instanceof Error ? err.message : "Product save error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteProduct = (product: ProductMeta) => {
    setSafetyDeleteInput("");
    setSafetyDeleteModal({
      type: "products",
      ids: [product.id],
      itemsSummary: `Product "${product.name}" (${product.sku_code || "No Code"})`,
      warningMessage: "Historical sales and purchase records will be preserved. You can restore deleted products anytime from Manage Other → Archived.",
    });
  };

  const renderBottomInspectorShell = <T extends string>(
    tabs: ReadonlyArray<{ id: T; label: string }> | string,
    activeTab: T,
    onTabChange: (id: T) => void,
    onClose: () => void,
    content: React.ReactNode,
  ) => (
    <div
      style={{ height: inspectorHeight }}
      className="relative z-20 border-t-2 border-border-strong bg-[#f1f4f8] dark:bg-[#14171f] shadow-[0_-8px_24px_rgba(0,0,0,0.08),0_-1px_3px_rgba(0,0,0,0.04)] flex flex-col shrink-0 animate-in slide-in-from-bottom-2 duration-150"
    >
      <div
        onMouseDown={handleStartResizeInspector}
        title="Drag up or down to resize panel"
        className={`h-3 w-full cursor-row-resize transition-all flex items-center justify-center shrink-0 border-b select-none group relative ${
          isResizingInspector
            ? "bg-brand/20 border-brand/50"
            : "bg-bg-subtle hover:bg-brand/10 border-border"
        }`}
      >
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-[1px] bg-border/60 pointer-events-none group-hover:bg-brand/30 transition-colors" />
        <div
          className={`relative z-10 px-3.5 py-0.5 rounded-full border shadow-2xs flex items-center gap-1 transition-all ${
            isResizingInspector
              ? "bg-bg-base border-brand text-brand ring-2 ring-brand/20 scale-105"
              : "bg-bg-base border-border-strong/90 text-text-muted group-hover:border-brand/70 group-hover:text-brand group-hover:scale-105"
          }`}
        >
          <span className="w-1 h-1 rounded-full bg-current opacity-70" />
          <span className="w-1 h-1 rounded-full bg-current opacity-70" />
          <span className="w-1 h-1 rounded-full bg-current opacity-70" />
        </div>
      </div>
      <div className="px-4 border-b border-border bg-bg-base flex items-center justify-between gap-4 shrink-0 shadow-xs h-10">
        <div className="flex items-center gap-6 h-full">
          {typeof tabs === "string" ? (
            <span className="text-xs font-bold text-text-primary tracking-wide flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-brand" />
              {tabs}
            </span>
          ) : (
            tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onTabChange(t.id)}
                className={`h-full text-xs font-semibold border-b-2 transition-all flex items-center gap-1.5 ${
                  activeTab === t.id
                    ? "border-brand text-brand font-bold"
                    : "border-transparent text-text-muted hover:text-text-primary hover:border-border"
                }`}
              >
                {t.label}
              </button>
            ))
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="w-7 h-7 rounded-md border border-border/60 hover:border-border hover:bg-bg-subtle flex items-center justify-center text-xs text-text-muted hover:text-text-primary transition-colors"
          title="Close Panel"
        >
          ✕
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-auto p-4 text-xs bg-[#f1f4f8] dark:bg-[#14171f] space-y-3">{content}</div>
    </div>
  );

  const renderAwsPropertySection = (
    title: string,
    fields: Array<{ label: string; value: React.ReactNode }>,
  ) => (
    <div className="rounded-xl border border-border bg-bg-base shadow-xs overflow-hidden">
      <div className="px-4 py-2 bg-bg-base border-b border-border text-[11px] font-bold text-text-primary tracking-wide flex items-center justify-between">
        <span>{title}</span>
      </div>
      <div className="bg-bg-subtle/80 flex items-stretch divide-x divide-border/80 overflow-x-auto">
        {fields.map((f) => (
          <div
            key={f.label}
            className="flex-1 min-w-[130px] p-3 flex flex-col justify-between"
          >
            <div className="text-[11px] font-medium text-text-muted mb-1 truncate">{f.label}</div>
            <div className="text-xs font-semibold text-text-primary break-words">{f.value}</div>
          </div>
        ))}
      </div>
    </div>
  );

  const renderProductStockCards = (item: InventoryItem) => {
    const totalUnits = item.boxes_in_stock * item.pieces_per_box + item.pieces_in_stock;
    const buyBox = Number(item.buying_price_box || 0);
    const buyPc = Number(item.buying_price_piece || 0);
    const sellBox = Number(item.selling_price_box || 0);
    const sellPc = Number(item.selling_price_piece || 0);
    const itemMode = resolveUnitMode(item.unit_mode, item.pieces_per_box);
    const prodMeta = products.find((p) => p.id === item.product_id);

    return (
      <div className="space-y-3">
        {prodMeta && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
              Quick Actions
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => handleOpenEditProduct(prodMeta)}
              className="h-8 px-3 text-xs gap-1.5 cursor-pointer"
            >
              <PencilIcon className="w-3.5 h-3.5" />
              Edit Product
            </Button>
          </div>
        )}
        {renderAwsPropertySection("Product", [
          {
            label: "Photo",
            value: (
              <GroceryPhotoThumbnail
                url={item.image_url}
                onClick={() => openProductPhotoModalByProductId(item.product_id, item.product_name)}
                title={`Product Photo: ${item.product_name}`}
              />
            ),
          },
          {
            label: "Item code",
            value: (
              <span className="font-mono font-bold text-text-primary">
                {item.stock_code || "-"}
              </span>
            ),
          },
          { label: "Product name", value: <span className="font-semibold">{item.product_name}</span> },
          { label: "Category", value: item.category_name || "General" },
          { label: "Supplier", value: item.supplier_name || "-" },
          {
            label: "Packaging",
            value: (
              <span className="font-mono tabular-nums">
                {itemMode === "BOX"
                  ? "Box Only"
                  : itemMode === "PIECE"
                  ? "Pcs Only"
                  : `${item.pieces_per_box} pcs in 1 box`}
              </span>
            ),
          },
        ])}
        {renderAwsPropertySection("Stock", [
          { label: "Boxes in stock", value: <span className="font-mono tabular-nums font-semibold">{item.boxes_in_stock}</span> },
          { label: "Pieces in stock", value: <span className="font-mono tabular-nums font-semibold">{item.pieces_in_stock}</span> },
          { label: "Total units", value: <span className="font-mono tabular-nums font-semibold">{totalUnits} Pcs</span> },
          { label: "Stock value", value: <span className="font-mono tabular-nums font-semibold text-brand">{formatMoneyKs(item.total_stock_value)}</span> },
        ])}
        {renderAwsPropertySection("Pricing", [
          { label: "Buying price / box", value: <span className="font-mono tabular-nums">{formatMoneyKs(buyBox || 0)}</span> },
          { label: "Buying price / piece", value: <span className="font-mono tabular-nums">{formatMoneyKs(buyPc || 0)}</span> },
          { label: "Selling price / box", value: <span className="font-mono tabular-nums font-semibold">{formatMoneyKs(sellBox || 0)}</span> },
          { label: "Selling price / piece", value: <span className="font-mono tabular-nums font-semibold">{formatMoneyKs(sellPc || 0)}</span> },
          { label: "Last stock in", value: <span className="font-mono tabular-nums">{formatTimestamp(item.last_inbound_time)}</span> },
        ])}
      </div>
    );
  };

  const renderInspectorMovementsTable = (
    rows: MovementItem[],
    _onJumpTab?: (tab: "purchases" | "sales") => void,
  ) => {
    if (rows.length === 0) {
      return (
        <div className="p-8 text-center text-xs text-text-muted bg-bg-base rounded-xl border border-border shadow-xs">
          No stock movements recorded yet.
        </div>
      );
    }
    return (
      <TableContainer className="shadow-xs border border-border rounded-lg bg-bg-base overflow-x-auto">
        <Thead className="bg-brand-subtle sticky top-0 z-10">
          <Tr>
            <Th className="w-12 min-w-[48px] text-center">#</Th>
            <Th className="min-w-[160px]">Date &amp; Time</Th>
            <Th className="min-w-[110px]">Item Code</Th>
            <Th className="min-w-[180px]">Product</Th>
            <Th className="min-w-[120px]">Category</Th>
            <Th className="min-w-[140px]">Reason</Th>
            <Th className="min-w-[160px] text-right">Previous Stock</Th>
            <Th className="min-w-[160px] text-right">Stock Change</Th>
            <Th className="min-w-[160px] text-right">Current Stock</Th>
          </Tr>
        </Thead>
        <Tbody>
          {rows.map((m, idx) => {
            const uPerBox = m.units_per_box || 1;
            const prevUnits = m.balance_after - m.qty_change;
            return (
              <Tr key={m.id}>
                <Td className="text-center font-mono text-xs">{idx + 1}</Td>
                <Td className="font-mono text-xs">{formatTimestamp(m.created_at)}</Td>
                <Td className="font-mono font-bold text-xs text-text-primary">{m.stock_code || "-"}</Td>
                <Td className="text-xs">
                  <div className="flex items-center gap-2">
                    <GroceryPhotoThumbnail
                      url={m.image_url}
                      onClick={() => openProductPhotoModalByProductId(m.product_id || 0, m.product_name)}
                      title={`Product Photo: ${m.product_name}`}
                    />
                    <span>{m.product_name}</span>
                  </div>
                </Td>
                <Td className="text-xs">{m.category_name || "General"}</Td>
                <Td className="text-xs">
                  {m.ref_type === "PURCHASE" ? (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold text-[11px]">
                      + Purchase In
                    </span>
                  ) : m.ref_type === "SALE" ? (
                    <span className="px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200 font-semibold text-[11px]">
                      - Sale Out
                    </span>
                  ) : m.ref_type === "SALE_VOID" ? (
                    <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 font-semibold text-[11px]">
                      + Sale Void
                    </span>
                  ) : m.ref_type === "PURCHASE_EDIT" ? (
                    <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold text-[11px]">
                      ~ Purchase Edit
                    </span>
                  ) : m.ref_type === "PURCHASE_CANCEL" ? (
                    <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 font-semibold text-[11px]">
                      - Purchase Cancel
                    </span>
                  ) : m.ref_type === "ADJUSTMENT" ? (
                    <span className="px-2 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 font-semibold text-[11px]">
                      ± Stock Adjustment
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md bg-bg-subtle text-text-secondary border border-border font-medium text-[11px]">
                      {m.ref_type}
                    </span>
                  )}
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs">
                  {formatCompoundUnits(prevUnits, uPerBox, false, m.unit_mode)}
                </Td>
                <Td
                  className={`text-right font-mono tabular-nums text-xs font-semibold ${
                    m.qty_change > 0
                      ? "text-emerald-600 dark:text-emerald-400"
                      : m.qty_change < 0
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-text-primary"
                  }`}
                >
                  {formatCompoundUnits(m.qty_change, uPerBox, true, m.unit_mode)}
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs font-semibold">
                  {formatCompoundUnits(m.balance_after, uPerBox, false, m.unit_mode)}
                </Td>
              </Tr>
            );
          })}
        </Tbody>
      </TableContainer>
    );
  };

  // Purchase Edit & Delete Handlers (syncs full multi-product Stock In order)
  const handleOpenEditPurchase = async (pur: PurchaseHistoryItem) => {
    if (!pur.purchase_order_no) {
      showToast("error", "This older Stock In record has no order number and cannot be edited safely.");
      return;
    }
    let itemsList: PurchaseHistoryItem[];
    try {
      itemsList = await fetchCompletePurchaseOrder<PurchaseHistoryItem>(session, GROCERY_BRANCH_ID, pur.purchase_order_no, pur.order_id);
    } catch (error) {
      showToast("error", error instanceof Error ? error.message : "Could not load Stock In order.");
      return;
    }
    const orderNo = pur.purchase_order_no;
    const freightTotal = itemsList.reduce((s, it) => s + (Number(it.freight_total) || 0), 0);
    setEditingStockInOrder({
      purchaseNo: orderNo,
      orderId: itemsList[0]?.order_id,
      orderVersion: itemsList[0]?.order_version,
      purchaseDate: extractDateOnly(pur.purchase_date || pur.created_at) || getTodayDateStr(),
      supplierId: pur.supplier_id ?? null,
      supplierName: pur.supplier_name || "Direct Supplier",
      ids: itemsList.map((it) => it.id),
      freightTotal,
      imageUrl: pur.purchase_image_url || null,
      imageUrls:
        pur.purchase_image_urls && pur.purchase_image_urls.length > 0
          ? pur.purchase_image_urls
          : pur.purchase_image_url
          ? [pur.purchase_image_url]
          : [],
      items: itemsList.map((it) => {
        const prod = products.find((p) => p.id === it.product_id);
        const u = it.pieces_per_box || prod?.units_per_box || 1;
        return {
          id: `${it.id}-${it.product_id}`,
          productId: it.product_id,
          name: it.product_name,
          skuCode: it.stock_code || prod?.sku_code || "",
          unitsPerBox: u,
          boxes: it.boxes_qty || 0,
          pieces: it.pieces_qty || 0,
          pricePerBox: it.price_per_box || 0,
          pricePerPiece:
            it.price_per_piece != null
              ? it.price_per_piece
              : u > 0
              ? Math.round(((it.price_per_box || 0) / u) * 100) / 100
              : 0,
          shippingCost: Number(it.freight_total || 0),
          sellingPriceBox: Number(prod?.selling_price_box ?? 0),
          sellingPricePiece: Number(prod?.selling_price_piece ?? 0),
          mfgDate: it.manufacture_date ? extractDateOnly(it.manufacture_date) : "",
          expDate: it.expire_date ? extractDateOnly(it.expire_date) : "",
        };
      }),
    });
    setDataEntryView("newPurchase");
  };

  // Sale Edit & Void Handlers
  const handleOpenEditSaleOrder = async (group: any) => {
    if (!group.items?.[0]?.sale_order_no) {
      showToast("error", "This older sale record has no order number and cannot be edited safely.");
      return;
    }
    try {
      const items = await fetchCompleteSaleOrder<SaleHistoryItem>(session, GROCERY_BRANCH_ID, group.items[0].sale_order_no, group.items[0].order_id);
      const first = items[0];
      const complete = {
        ...group,
        items,
        ids: items.map((item) => item.id),
        customer: first.customer_name || "Walk-in",
        paymentMethod: first.payment_method || "Cash",
        operatorName: first.operator_name || "",
        totalPaid: items.reduce((sum, item) => sum + Number(item.paid_amount || 0), 0),
        totalBill: items.reduce((sum, item) => sum + Number(item.total_amount || 0), 0),
      };
      setEditingSaleOrderGroup(complete);
      setEditSaleGroupCustomer(complete.customer === "Walk-in" ? "" : complete.customer);
      setEditSaleGroupPaymentMethod(complete.paymentMethod);
      setEditSaleGroupPaidStr(String(complete.totalPaid));
      setEditSaleGroupStaff(complete.operatorName || session?.user?.name || "Cashier");
    } catch (error) {
      showToast("error", error instanceof Error ? error.message : "Could not load sale order.");
    }
  };

  const handleSaveEditSaleOrderGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSaleOrderGroup || submitting) return;
    setSubmitting(true);
    let updatedCount = 0;
    try {
      const paidNum = Math.max(0, parseFloat(editSaleGroupPaidStr.replace(/,/g, "")) || 0);
      const items = editingSaleOrderGroup.items || [];
      const itemPaidAmounts = allocateNetItemPaidAmounts(
        paidNum,
        items.map((it: any) => Number(it.total_amount || 0)),
        0
      );

      const orderId = items[0]?.order_id as number | null | undefined;
      if (orderId) {
        const response = await fetch(`${apiBaseUrl}/api/grocery/sale-order/${orderId}/metadata`, {
          method: "PUT",
          headers,
          body: JSON.stringify({
            branch_id: GROCERY_BRANCH_ID,
            expected_version: items[0]?.order_version,
            customer_name: editSaleGroupCustomer.trim() || null,
            payment_method: editSaleGroupPaymentMethod,
            operator_name: editSaleGroupStaff || session?.user?.email || "Cashier",
            payments: items.map((item: SaleHistoryItem, index: number) => ({ id: item.id, paid_amount: itemPaidAmounts[index] ?? 0 })),
          }),
        });
        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(err, "Failed to update sale order"));
        }
        invalidateGroceryOfflineCaches();
        showToast("success", `Sale order ${editingSaleOrderGroup.saleNo} updated successfully.`);
        setEditingSaleOrderGroup(null);
        loadAllData("sales");
        return;
      }

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const itemPaid = itemPaidAmounts[i] ?? 0;
        const payload = {
          branch_id: GROCERY_BRANCH_ID,
          customer_name: editSaleGroupCustomer.trim() || null,
          payment_method: editSaleGroupPaymentMethod,
          operator_name: editSaleGroupStaff || session?.user?.email || "Cashier",
          paid_amount: itemPaid,
        };

        const res = await fetch(`${apiBaseUrl}/api/grocery/sales/${item.id}`, {
          method: "PUT",
          headers,
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(err, "Failed to update sale record"));
        }
        updatedCount += 1;
      }

      invalidateGroceryOfflineCaches();
      showToast("success", `Sale order ${editingSaleOrderGroup.saleNo} updated successfully.`);
      setEditingSaleOrderGroup(null);
      loadAllData("sales");
    } catch (err: unknown) {
      if (updatedCount > 0) {
        invalidateGroceryOfflineCaches();
        loadAllData("sales");
      }
      showToast("error", err instanceof Error ? err.message : "Sale update error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditSaleInPosRegister = (group: any) => {
    const mappedCart: CartItem[] = group.items.map((it: SaleHistoryItem) => {
      const prod = productMap.get(it.product_id || 0);
      const invItem = invMap.get(it.product_id || 0);
      const stockInPieces = invItem
        ? invItem.boxes_in_stock * invItem.pieces_per_box + invItem.pieces_in_stock
        : 0;
      return {
        product_id: it.product_id || 0,
        product_name: it.product_name || prod?.name || "Item",
        sku_code: it.stock_code || prod?.sku_code || null,
        category_name: it.category_name || prod?.category_name || null,
        boxes_sold: it.boxes_sold,
        pieces_sold: it.pieces_sold,
        price_per_box: it.price_per_box,
        price_per_piece: it.price_per_piece,
        pieces_per_box: Number((it as any).units_per_box_snapshot ?? prod?.units_per_box ?? 1),
        in_stock_pieces: stockInPieces,
        image_url: it.image_url || prod?.image_url || null,
      };
    });
    const firstItem = group.items?.[0] as SaleHistoryItem | undefined;
    const totalDiscount = (group.items || []).reduce(
      (sum: number, it: SaleHistoryItem) => sum + Number(it.discount_amount || 0),
      0
    );
    const slipPhotos =
      firstItem?.sale_image_urls && firstItem.sale_image_urls.length > 0
        ? firstItem.sale_image_urls
        : firstItem?.sale_image_url
        ? [firstItem.sale_image_url]
        : [];
    const hasRealOrderNo = (group.items || []).some((it: SaleHistoryItem) => Boolean(it.sale_order_no));

    setCart(mappedCart);
    setEditingPosSaleOrderNo(group.saleNo || null);
    setEditingPosSaleMeta({
      orderNo: group.saleNo || "",
      orderId: firstItem?.order_id,
      orderVersion: firstItem?.order_version,
      saleDate: extractDateOnly(group.saleDate || group.createdAt) || getTodayDateStr(),
      ids: group.ids || (group.items || []).map((it: SaleHistoryItem) => it.id),
      isSyntheticOrderNo: !hasRealOrderNo,
    });
    setPosDiscountVal(totalDiscount);
    setPosDiscountMode("amount");
    setPosSlipPhotos(slipPhotos);
    setCustomerName(group.customer === "Walk-in" || group.customer === "Walk-in Customer" ? "" : group.customer || "");
    setSelectedPaymentMethod(group.paymentMethod || "Cash");
    setPaidAmountStr(String(group.totalPaid ?? group.totalBill ?? ""));
    setIsPaidManuallyEdited(true);
    setEditingSaleOrderGroup(null);
    setDataEntryView("none");
    onSubSectionChange?.("groceryPos");
    showToast("info", `Sale order ${group.saleNo} loaded into POS Register.`);
  };

  const handleOpenEditSale = (sale: SaleHistoryItem) => {
    setEditingSale(sale);
    setEditSaleCustomer(sale.customer_name || "");
    setEditSalePaymentMethod(sale.payment_method || "Cash");
    setEditSalePaidStr(sale.paid_amount.toString());
    setEditSaleStaff(sale.operator_name);
  };

  const handleSaveEditSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSale || submitting) return;
    setSubmitting(true);
    try {
      const paidNum = Math.max(0, parseFloat(editSalePaidStr.replace(/,/g, "")) || 0);
      const payload = {
        branch_id: GROCERY_BRANCH_ID,
        customer_name: editSaleCustomer.trim() || null,
        payment_method: editSalePaymentMethod,
        operator_name: editSaleStaff || session?.user.email || "Cashier",
        paid_amount: paidNum,
      };

      const res = await fetch(`${apiBaseUrl}/api/grocery/sales/${editingSale.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to update sale"));
      }

      invalidateGroceryOfflineCaches();
      showToast("success", "Sale record updated successfully.");
      setEditingSale(null);
      loadAllData("sales");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Sale update error");
    } finally {
      setSubmitting(false);
    }
  };

  // Batch Delete Opening Handler
  const handleOpenBatchDelete = async (type: "products" | "purchases" | "sales") => {
    setSafetyDeleteInput("");
    setVoidReason("");
    if (type === "products") {
      const count = selectedProductIds.length;
      if (count === 0) return;
      const names = products
        .filter((p) => selectedProductIdSet.has(p.id))
        .map((p) => p.name)
        .slice(0, 3)
        .join(", ");
      const extra = count > 3 ? ` and ${count - 3} more` : "";
      setSafetyDeleteModal({
        type: "products",
        ids: [...selectedProductIds],
        itemsSummary: `${count} Product(s): ${names}${extra}`,
        warningMessage:
          "Historical sales and purchase records will be preserved. You can restore deleted products anytime from Manage Other → Archived.",
      });
    } else if (type === "purchases") {
      const selected = purchasesHistory.filter((item) => selectedPurchaseIdSet.has(item.id));
      if (!selected.length) return;
      if (selected.some((item) => !item.purchase_order_no)) {
        showToast("error", "An older Stock In record cannot be identified safely. Ask an administrator to review it.");
        return;
      }
      let orders: PurchaseHistoryItem[][];
      try {
        const numbers = Array.from(new Set(selected.map((item) => item.purchase_order_no!)));
        orders = await Promise.all(numbers.map((number) => fetchCompletePurchaseOrder<PurchaseHistoryItem>(session, GROCERY_BRANCH_ID, number, selected.find((item) => item.purchase_order_no === number)?.order_id)));
      } catch (error) {
        showToast("error", error instanceof Error ? error.message : "Could not load complete Stock In orders.");
        return;
      }
      const items = orders.flat();
      const totalUnits = items.reduce((sum, item) => sum + item.boxes_qty * (item.pieces_per_box || 1) + item.pieces_qty, 0);
      setSafetyDeleteModal({
        type: "purchases",
        ids: items.map((item) => item.id),
        expectedVersions: Object.fromEntries(items.filter((item) => item.order_id && item.order_version).map((item) => [String(item.order_id), item.order_version!])),
        itemsSummary: `${orders.length} Stock In order(s), ${items.length} product line(s)`,
        impactDescription: `Deleting will reverse and deduct a total of ${totalUnits} piece(s) from current inventory stock.`,
      });
    } else if (type === "sales") {
      const selected = salesHistory.filter((item) => selectedSaleIdSet.has(item.id));
      if (!selected.length) return;
      if (selected.some((item) => !item.sale_order_no)) {
        showToast("error", "An older sale record cannot be identified safely. Ask an administrator to review it.");
        return;
      }
      let orders: SaleHistoryItem[][];
      try {
        const numbers = Array.from(new Set(selected.map((item) => item.sale_order_no!)));
        orders = await Promise.all(numbers.map((number) => fetchCompleteSaleOrder<SaleHistoryItem>(session, GROCERY_BRANCH_ID, number, selected.find((item) => item.sale_order_no === number)?.order_id)));
      } catch (error) {
        showToast("error", error instanceof Error ? error.message : "Could not load complete sale orders.");
        return;
      }
      const items = orders.flat();
      const totalUnits = items.reduce((sum, item) => sum + item.deducted_units, 0);
      setSafetyDeleteModal({
        type: "sales",
        ids: items.map((item) => item.id),
        expectedVersions: Object.fromEntries(items.filter((item) => item.order_id && item.order_version).map((item) => [String(item.order_id), item.order_version!])),
        itemsSummary: `${orders.length} sale order(s), ${items.length} product line(s)`,
        impactDescription: `Deleting will restore a total of ${totalUnits} piece(s) back into inventory stock.`,
      });
    }
  };

  // Confirm Safety Deletion (Requires typing DELETE)
  const handleConfirmSafetyDelete = async () => {
    if (!safetyDeleteModal || submitting) return;
    if (safetyDeleteInput.trim().toUpperCase() !== "DELETE") {
      showToast("error", "Please type DELETE in capital letters to confirm.");
      return;
    }
    if (safetyDeleteModal.type !== "products" && !voidReason.trim()) {
      showToast("error", "Please enter a reason for deleting.");
      return;
    }
    setSubmitting(true);
    try {
      const { type, ids } = safetyDeleteModal;
      const res = await fetch(`${apiBaseUrl}/api/grocery/${type}/batch-delete`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ids, force: type !== "products", reason: voidReason.trim() || undefined, expected_versions: safetyDeleteModal.expectedVersions }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Deletion failed"));
      }
      const data = await res.json();
      invalidateGroceryOfflineCaches();
      showToast("success", `Successfully deleted ${data.deleted_count || ids.length} ${type} item(s).`);
      if (type === "products") {
        setSelectedProductIds([]);
        if (inspectedProductId !== null && ids.includes(inspectedProductId)) {
          setInspectedProductId(null);
        }
      }
      if (type === "purchases") setSelectedPurchaseIds([]);
      if (type === "sales") setSelectedSaleIds([]);
      setSafetyDeleteModal(null);
      setSafetyDeleteInput("");
      loadAllData(type === "products" ? "inventory" : type);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Deletion failed");
    } finally {
      setSubmitting(false);
    }
  };

  // Receipt Printing Handler
  const triggerPrintReceipt = (data: {
    orderId?: string | number;
    date?: string;
    customer?: string;
    cashier?: string;
    paymentMethod?: string;
    items: Array<{
      product_name: string;
      boxes_sold: number;
      pieces_sold: number;
      price_per_box: number;
      price_per_piece: number;
    }>;
    discount?: number;
    total: number;
    paid: number;
    debt: number;
  }) => {
    const rawDate = data.date || formatTimestamp(new Date().toISOString());
    const dateParts = rawDate.split(" ");
    const orderDate = dateParts[0] || getTodayDateStr();
    const orderTime = dateParts.slice(1).join(" ") || "";
    const itemsSubtotal = data.items.reduce(
      (sum, it) => sum + it.boxes_sold * it.price_per_box + it.pieces_sold * it.price_per_piece,
      0
    );
    const effectiveDiscount =
      data.discount != null ? data.discount : Math.max(0, itemsSubtotal - data.total);

    const shareData: ReceiptShareData = {
      branchName: "Demo Grocery",
      saleNo: String(data.orderId || ""),
      orderDate,
      orderTime,
      customer: data.customer || "Walk-in",
      paymentMethod: data.paymentMethod || "Cash",
      items: data.items.map((it) => ({
        name: it.product_name,
        boxes: it.boxes_sold,
        pieces: it.pieces_sold,
        total: it.boxes_sold * it.price_per_box + it.pieces_sold * it.price_per_piece,
      })),
      subtotal: itemsSubtotal > 0 ? itemsSubtotal : data.total,
      discount: effectiveDiscount,
      total: data.total,
      cashReceived: data.paid,
      debt: data.debt,
    };

    setPrintingReceiptData({
      orderId: data.orderId || `ORD-${Date.now().toString().slice(-6)}`,
      date: data.date || new Date().toLocaleString(),
      customer: data.customer || "Walk-in Customer",
      cashier: data.cashier || session?.user.email || "Cashier",
      paymentMethod: data.paymentMethod || "Cash",
      items: data.items,
      total: data.total,
      paid: data.paid,
      debt: data.debt,
    });

    setReceiptPreviewData(shareData);
  };

  const renderNewProductPage = () => {
    return (
      <div className="flex-1 flex flex-col bg-bg-base overflow-y-auto w-full pb-8">
        {/* Sticky Top Header */}
        <div className="sticky top-0 z-20 border-b border-border bg-bg-base/95 backdrop-blur-sm px-6 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setDataEntryView("none");
                setEditingProduct(null);
                setProdExistingPhotoUrls([]);
                clearPendingProdPhotos();
              }}
              className="h-9 px-2.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-subtle transition-colors flex items-center gap-1.5 text-xs font-medium cursor-pointer"
            >
              <ArrowLeftIcon className="w-4 h-4" />
              <span>Back</span>
            </button>
            <div>
              <h1 className="text-base font-bold text-text-primary">
                {editingProduct ? "Edit Product" : "New Product"}
              </h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setDataEntryView("none");
                setEditingProduct(null);
                setProdExistingPhotoUrls([]);
                clearPendingProdPhotos();
              }}
              className="h-9 px-3.5 text-xs cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={submitting}
              onClick={handleSaveProduct}
              className="h-9 px-4 gap-1.5 shadow-xs text-xs font-semibold cursor-pointer"
            >
              {submitting ? "Saving..." : editingProduct ? "Update Product" : "Save Product"}
            </Button>
          </div>
        </div>

        {/* Form Body - 2-Column Desktop Workspace */}
        <div className="max-w-6xl mx-auto w-full px-6 py-5 text-xs">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Basic Info, Pricing, Stock & Dates */}
            <div className="lg:col-span-8 space-y-5 min-w-0">
              {/* Card 1: Basic Information & Unit */}
              <Card className="p-5 rounded-2xl space-y-4">
                <div className="flex items-center gap-2 border-b border-border/60 pb-2.5">
                  <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
                    <PackageIcon className="w-4 h-4" />
                  </div>
                  <h2 className="text-xs font-bold uppercase tracking-wider text-text-primary">
                    Basic Information &amp; Unit
                  </h2>
                </div>

                <div className="space-y-3.5">
                  <div>
                    <label className="block font-semibold text-text-secondary mb-1">
                      Product Name <span className="text-rose-500">*</span>
                    </label>
                    <Input
                      type="text"
                      required
                      placeholder="e.g. Myanmar Milk Tea 3-in-1"
                      value={prodFormName}
                      onChange={(e) => setProdFormName(e.target.value)}
                      className="w-full h-9 text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-semibold text-text-secondary">Category</label>
                        <button
                          type="button"
                          onClick={() => setIsAddCategoryModalOpen(true)}
                          className="text-[11px] text-brand hover:underline font-semibold cursor-pointer"
                        >
                          + New
                        </button>
                      </div>
                      <SearchableSuggest
                        value={prodFormCatName}
                        onChange={(val) => {
                          setProdFormCatName(val);
                          const matched = categories.find((c) => c.name.toLowerCase() === val.trim().toLowerCase());
                          setProdFormCatId(matched ? matched.id : null);
                        }}
                        onSelectOption={(opt) => {
                          setProdFormCatId(Number(opt.id));
                          setProdFormCatName(opt.label);
                        }}
                        options={categorySuggestions}
                        placeholder="Select category..."
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-semibold text-text-secondary">Item Code</label>
                        <button
                          type="button"
                          onClick={async () => {
                            const nextCode = await fetchNextStockCode();
                            setProdFormSku(nextCode);
                          }}
                          className="text-[11px] text-brand hover:underline font-semibold cursor-pointer"
                        >
                          Auto Code
                        </button>
                      </div>
                      <Input
                        type="text"
                        placeholder="e.g. BW-1"
                        value={prodFormSku}
                        onChange={(e) => setProdFormSku(e.target.value)}
                        className="font-mono h-9 text-xs"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end pt-1">
                    <div>
                      <label className="block font-semibold text-text-secondary mb-1">
                        Unit Type <span className="text-rose-500">*</span>
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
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
                              setProdFormUnitMode(opt.id);
                              if (opt.id === "BOX") {
                                setProdFormUnitsPerBoxStr("1");
                                if ((parseFloat(prodFormSellingBoxStr) || 0) <= 0 && (parseFloat(prodFormSellingPieceStr) || 0) > 0) {
                                  setProdFormSellingBoxStr(prodFormSellingPieceStr);
                                }
                                setProdFormSellingPieceStr("0");
                                if ((parseFloat(prodFormBuyingBoxStr) || 0) <= 0 && (parseFloat(prodFormBuyingPieceStr) || 0) > 0) {
                                  setProdFormBuyingBoxStr(prodFormBuyingPieceStr);
                                }
                                setProdFormBuyingPieceStr("0");
                                if ((parseInt(prodFormBoxesOnHandStr, 10) || 0) === 0 && (parseInt(prodFormPiecesOnHandStr, 10) || 0) !== 0) {
                                  setProdFormBoxesOnHandStr(prodFormPiecesOnHandStr);
                                }
                                setProdFormPiecesOnHandStr("0");
                              } else if (opt.id === "PIECE") {
                                setProdFormUnitsPerBoxStr("1");
                                if ((parseFloat(prodFormSellingPieceStr) || 0) <= 0 && (parseFloat(prodFormSellingBoxStr) || 0) > 0) {
                                  setProdFormSellingPieceStr(prodFormSellingBoxStr);
                                }
                                setProdFormSellingBoxStr("0");
                                if ((parseFloat(prodFormBuyingPieceStr) || 0) <= 0 && (parseFloat(prodFormBuyingBoxStr) || 0) > 0) {
                                  setProdFormBuyingPieceStr(prodFormBuyingBoxStr);
                                }
                                setProdFormBuyingBoxStr("0");
                                if ((parseInt(prodFormPiecesOnHandStr, 10) || 0) === 0 && (parseInt(prodFormBoxesOnHandStr, 10) || 0) !== 0) {
                                  setProdFormPiecesOnHandStr(prodFormBoxesOnHandStr);
                                }
                                setProdFormBoxesOnHandStr("0");
                              } else if ((parseInt(prodFormUnitsPerBoxStr.replace(/,/g, ""), 10) || 1) < 2) {
                                setProdFormUnitsPerBoxStr("2");
                              }
                            }}
                            className={`h-9 px-2 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                              prodFormUnitMode === opt.id
                                ? "bg-brand text-white border-brand"
                                : "bg-bg-subtle text-text-secondary border-border hover:bg-bg-muted"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {prodFormUnitMode === "BOTH" && (
                      <div>
                        <label className="block font-semibold text-text-secondary mb-1">
                          Pcs in 1 Box <span className="text-rose-500">*</span>
                        </label>
                        <Input
                          type="text"
                          inputMode="numeric"
                          placeholder="2"
                          value={prodFormUnitsPerBoxStr}
                          onChange={(e) => setProdFormUnitsPerBoxStr(e.target.value)}
                          className="font-mono tabular-nums h-9 text-xs"
                        />
                      </div>
                    )}
                  </div>
                </div>
              </Card>

              {/* Card 2: Buying & Selling Prices */}
              <Card className="p-5 rounded-2xl space-y-4">
                <div>
                  <h2 className="text-xs font-bold uppercase tracking-wider text-text-primary mb-2.5">
                    Buying Prices (Optional)
                  </h2>
                  <div className={`grid grid-cols-1 ${prodFormUnitMode === "BOTH" ? "sm:grid-cols-2" : ""} gap-3.5`}>
                    {prodFormUnitMode !== "PIECE" && (
                      <div>
                        <label className="block font-semibold text-text-secondary mb-1">
                          Buying Price / Box (MMK)
                        </label>
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder="0"
                          value={prodFormBuyingBoxStr}
                          onChange={(e) => setProdFormBuyingBoxStr(e.target.value)}
                          className="font-mono tabular-nums h-9 text-xs"
                        />
                      </div>
                    )}

                    {prodFormUnitMode !== "BOX" && (
                      <div>
                        <label className="block font-semibold text-text-secondary mb-1">
                          Buying Price / Pc (MMK)
                        </label>
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder="0"
                          value={prodFormBuyingPieceStr}
                          onChange={(e) => setProdFormBuyingPieceStr(e.target.value)}
                          className="font-mono tabular-nums h-9 text-xs"
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-3.5 border-t border-border/60">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-text-primary mb-2.5">
                    Selling Prices
                  </h2>
                  <div className={`grid grid-cols-1 ${prodFormUnitMode === "BOTH" ? "sm:grid-cols-2" : ""} gap-3.5`}>
                    {prodFormUnitMode !== "PIECE" && (
                      <div>
                        <label className="block font-semibold text-text-secondary mb-1">
                          Selling Price / Box (MMK)
                        </label>
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder="0"
                          value={prodFormSellingBoxStr}
                          onChange={(e) => {
                            const val = e.target.value;
                            setProdFormSellingBoxStr(val);
                            if (prodFormUnitMode === "BOTH") {
                              const num = parseFloat(val.replace(/,/g, "")) || 0;
                              const u = parseInt(prodFormUnitsPerBoxStr.replace(/,/g, "")) || 1;
                              if (prodSellPieceAutoRef.current || !prodFormSellingPieceStr || prodFormSellingPieceStr === "0") {
                                setProdFormSellingPieceStr(u > 0 && num > 0 ? Math.round(num / u).toString() : "0");
                                prodSellPieceAutoRef.current = true;
                              }
                            }
                          }}
                          className="font-mono tabular-nums h-9 text-xs"
                        />
                      </div>
                    )}

                    {prodFormUnitMode !== "BOX" && (
                      <div>
                        <label className="block font-semibold text-text-secondary mb-1">
                          Selling Price / Pc (MMK)
                        </label>
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder="0"
                          value={prodFormSellingPieceStr}
                          onChange={(e) => {
                            setProdFormSellingPieceStr(e.target.value);
                            const v = e.target.value.trim();
                            prodSellPieceAutoRef.current = v === "" || v === "0";
                          }}
                          className="font-mono tabular-nums h-9 text-xs"
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Live Profit Preview Strip */}
                {(() => {
                  const buyB = parseFloat(prodFormBuyingBoxStr.replace(/,/g, "") || "0") || 0;
                  const sellB = parseFloat(prodFormSellingBoxStr.replace(/,/g, "") || "0") || 0;
                  const buyP = parseFloat(prodFormBuyingPieceStr.replace(/,/g, "") || "0") || 0;
                  const sellP = parseFloat(prodFormSellingPieceStr.replace(/,/g, "") || "0") || 0;
                  const profitB = sellB - buyB;
                  const profitP = sellP - buyP;
                  if (sellB <= 0 && sellP <= 0) return null;
                  return (
                    <div className="pt-3 border-t border-border/60 flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums">
                      <span className="font-sans font-semibold text-text-muted">Estimated Margin:</span>
                      {prodFormUnitMode !== "PIECE" && sellB > 0 && (
                        <span className={`px-2 py-0.5 rounded-md border ${profitB >= 0 ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20" : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20"}`}>
                          Box: {profitB >= 0 ? "+" : ""}{Math.round(profitB).toLocaleString()} MMK
                        </span>
                      )}
                      {prodFormUnitMode !== "BOX" && sellP > 0 && (
                        <span className={`px-2 py-0.5 rounded-md border ${profitP >= 0 ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20" : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20"}`}>
                          Pc: {profitP >= 0 ? "+" : ""}{Math.round(profitP).toLocaleString()} MMK
                        </span>
                      )}
                    </div>
                  );
                })()}
              </Card>

              {/* Card 3: On Hand Stock & Dates */}
              <Card className="p-5 rounded-2xl space-y-4">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-text-primary">
                      On Hand Stock
                    </h2>
                    {!isAdminUser && (
                      <span className="text-[11px] text-text-muted">
                        Admin only — use Stock In to add stock
                      </span>
                    )}
                  </div>
                  {prodStockConflict && (
                    <div className="mb-3">
                      <GroceryStockConflictBanner
                        conflict={prodStockConflict}
                        onAcceptVersion={(nextVer, nextStart) => {
                          setProdFormStockVersion(nextVer);
                          setProdFormStockStartUnits(nextStart);
                          setProdFormCountStartedAt(new Date().toISOString());
                          setProdStockConflict(null);
                        }}
                      />
                    </div>
                  )}
                  <div className={`grid grid-cols-1 ${prodFormUnitMode === "BOTH" ? "sm:grid-cols-2" : ""} gap-3.5 ${!isAdminUser ? "opacity-60" : ""}`}>
                    {prodFormUnitMode !== "PIECE" && (
                      <div>
                        <label className="block font-semibold text-text-secondary mb-1">
                          Boxes on Hand
                        </label>
                        <Input
                          type="text"
                          inputMode="numeric"
                          placeholder="0"
                          disabled={!isAdminUser}
                          value={prodFormBoxesOnHandStr}
                          onChange={(e) => setProdFormBoxesOnHandStr(e.target.value)}
                          className="font-mono tabular-nums h-9 text-xs"
                        />
                      </div>
                    )}

                    {prodFormUnitMode !== "BOX" && (
                      <div>
                        <label className="block font-semibold text-text-secondary mb-1">
                          Pcs on Hand
                        </label>
                        <Input
                          type="text"
                          inputMode="numeric"
                          placeholder="0"
                          disabled={!isAdminUser}
                          value={prodFormPiecesOnHandStr}
                          onChange={(e) => setProdFormPiecesOnHandStr(e.target.value)}
                          className="font-mono tabular-nums h-9 text-xs"
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-3.5 border-t border-border/60">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-text-primary mb-2.5">
                    Dates (Optional)
                  </h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-semibold text-text-secondary">MFG Date</label>
                        {prodFormMfgDate && (
                          <button
                            type="button"
                            onClick={() => setProdFormMfgDate("")}
                            className="text-[11px] font-bold text-text-muted hover:text-rose-500 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <Input
                        type="date"
                        value={prodFormMfgDate}
                        onChange={(e) => setProdFormMfgDate(e.target.value)}
                        className="font-mono tabular-nums h-9 text-xs"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-semibold text-text-secondary">EXP Date</label>
                        {prodFormExpDate && (
                          <button
                            type="button"
                            onClick={() => setProdFormExpDate("")}
                            className="text-[11px] font-bold text-text-muted hover:text-rose-500 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <Input
                        type="date"
                        value={prodFormExpDate}
                        onChange={(e) => setProdFormExpDate(e.target.value)}
                        className="font-mono tabular-nums h-9 text-xs"
                      />
                    </div>
                  </div>
                </div>
              </Card>
            </div>

            {/* Right Column: Sticky Product Photo & Summary */}
            <aside className="lg:col-span-4 lg:sticky lg:top-4 space-y-4">
              <Card className="p-5 rounded-2xl space-y-3.5">
                <div className="flex items-center justify-between border-b border-border/60 pb-2.5">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-text-primary">
                    Product Photos
                    {prodExistingPhotoUrls.length + prodPendingPhotos.length > 0 && (
                      <span className="ml-1.5 text-text-muted font-semibold">
                        ({prodExistingPhotoUrls.length + prodPendingPhotos.length})
                      </span>
                    )}
                  </h2>
                  {prodExistingPhotoUrls.length + prodPendingPhotos.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setProdExistingPhotoUrls([]);
                        clearPendingProdPhotos();
                      }}
                      className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <TrashIcon className="w-3 h-3" />
                      Clear All
                    </button>
                  )}
                </div>

                {prodExistingPhotoUrls.length + prodPendingPhotos.length > 0 ? (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-3 gap-2">
                      {prodExistingPhotoUrls.map((rawUrl, idx) => {
                        const resolved = resolveGroceryImageUrl(rawUrl) || rawUrl;
                        return (
                          <div
                            key={`existing-${idx}-${rawUrl}`}
                            className="relative group aspect-square rounded-xl border border-border overflow-hidden bg-bg-subtle"
                          >
                            <img
                              src={resolved}
                              alt={`Product ${idx + 1}`}
                              className="w-full h-full object-cover cursor-pointer"
                              onClick={() => setLightboxImageUrl(resolved)}
                            />
                            {idx === 0 && (
                              <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/65 text-[9px] font-bold text-white uppercase tracking-wide">
                                Cover
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setProdExistingPhotoUrls((prev) => prev.filter((_, i) => i !== idx))
                              }
                              aria-label="Remove photo"
                              className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/65 hover:bg-rose-600 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                            >
                              <XIcon className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}
                      {prodPendingPhotos.map((item, idx) => {
                        const isCover = prodExistingPhotoUrls.length === 0 && idx === 0;
                        return (
                          <div
                            key={`pending-${idx}-${item.preview}`}
                            className="relative group aspect-square rounded-xl border border-brand/50 overflow-hidden bg-bg-subtle"
                          >
                            <img
                              src={item.preview}
                              alt={`Pending ${idx + 1}`}
                              className="w-full h-full object-cover cursor-pointer"
                              onClick={() => setLightboxImageUrl(item.preview)}
                            />
                            {isCover && (
                              <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/65 text-[9px] font-bold text-white uppercase tracking-wide">
                                Cover
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                URL.revokeObjectURL(item.preview);
                                prodPendingBlobUrlsRef.current =
                                  prodPendingBlobUrlsRef.current.filter((u) => u !== item.preview);
                                setProdPendingPhotos((prev) => prev.filter((_, i) => i !== idx));
                              }}
                              aria-label="Remove pending photo"
                              className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/65 hover:bg-rose-600 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                            >
                              <XIcon className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    <label className="w-full h-9 rounded-xl border border-border bg-bg-subtle hover:border-brand hover:bg-bg-base flex items-center justify-center gap-1.5 cursor-pointer text-xs font-semibold text-text-secondary hover:text-text-primary transition-colors">
                      <UploadIcon className="w-3.5 h-3.5" />
                      <span>Add Photos</span>
                      <input
                        type="file"
                        multiple
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const files = Array.from(e.target.files || []);
                          if (files.length > 0) {
                            const added = files.map((file) => {
                              const preview = URL.createObjectURL(file);
                              prodPendingBlobUrlsRef.current.push(preview);
                              return { file, preview };
                            });
                            setProdPendingPhotos((prev) => [...prev, ...added]);
                          }
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                ) : (
                  <label className="w-full aspect-[4/3] border border-dashed border-border hover:border-brand rounded-xl p-4 flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors text-text-muted hover:text-text-primary bg-bg-subtle/30">
                    <div className="w-10 h-10 rounded-xl bg-brand/10 text-brand flex items-center justify-center">
                      <UploadIcon className="w-5 h-5" />
                    </div>
                    <span className="text-xs font-semibold text-center">Upload Product Photos</span>
                    <span className="text-[11px] text-text-muted text-center">PNG, JPG, WEBP • Multi-select</span>
                    <input
                      type="file"
                      multiple
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const files = Array.from(e.target.files || []);
                        if (files.length > 0) {
                          const added = files.map((file) => {
                            const preview = URL.createObjectURL(file);
                            prodPendingBlobUrlsRef.current.push(preview);
                            return { file, preview };
                          });
                          setProdPendingPhotos((prev) => [...prev, ...added]);
                        }
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
              </Card>

              <Card className="p-5 rounded-2xl space-y-2.5 text-xs">
                <h2 className="text-xs font-bold uppercase tracking-wider text-text-primary border-b border-border/60 pb-2">
                  Summary
                </h2>
                <div className="flex items-center justify-between">
                  <span className="text-text-muted">Item Code</span>
                  <span className="font-mono font-semibold text-text-primary">
                    {prodFormSku.trim() || "Auto"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-text-muted">Unit Type</span>
                  <span className="font-mono font-semibold text-text-primary">
                    {prodFormUnitMode === "BOX"
                      ? "Box Only"
                      : prodFormUnitMode === "PIECE"
                      ? "Pcs Only"
                      : `${prodFormUnitsPerBoxStr || 1} pcs in 1 box`}
                  </span>
                </div>
                {prodFormUnitMode !== "PIECE" && (
                  <div className="flex items-center justify-between">
                    <span className="text-text-muted">Sell / Box</span>
                    <span className="font-mono tabular-nums font-bold text-text-primary">
                      {(parseFloat(prodFormSellingBoxStr.replace(/,/g, "") || "0") || 0).toLocaleString()} MMK
                    </span>
                  </div>
                )}
                {prodFormUnitMode !== "BOX" && (
                  <div className="flex items-center justify-between">
                    <span className="text-text-muted">Sell / Pc</span>
                    <span className="font-mono tabular-nums font-bold text-text-primary">
                      {(parseFloat(prodFormSellingPieceStr.replace(/,/g, "") || "0") || 0).toLocaleString()} MMK
                    </span>
                  </div>
                )}
              </Card>
            </aside>
          </div>
        </div>
      </div>
    );
  };


  if (isMobile) {
    return (
      <GroceryMobileShell
        session={session}
        profile={profile}
        onSignOut={onSignOut}
        branchId={GROCERY_BRANCH_ID}
        branchName="Demo Grocery"
        products={products}
        suppliers={suppliers}
        categories={categories}
        paymentMethods={paymentMethods}
        inventory={inventory}
        salesHistory={salesHistory}
        purchasesHistory={purchasesHistory}
        movements={movements}
        lang={lang}
        onRefreshData={loadAllData}
      />
    );
  }

  return (
    <div className="w-full h-full flex flex-col bg-bg-base overflow-hidden select-none">
      {dataEntryView === "newProduct" ? (
        renderNewProductPage()
      ) : dataEntryView === "newPurchase" ? (
        <div className="flex-1 flex flex-col bg-bg-base overflow-y-auto w-full pb-8">
          <GroceryDesktopStockIn
            session={session}
            branchId={GROCERY_BRANCH_ID}
            products={products}
            inventory={inventory}
            categories={categories}
            suppliers={suppliers}
            purchasesHistory={purchasesHistory}
            editingOrder={editingStockInOrder}
            lang={lang}
            onCancel={() => {
              setEditingStockInOrder(null);
              setDataEntryView("none");
            }}
            onCompleted={(scope) => {
              setEditingStockInOrder(null);
              setDataEntryView("none");
              loadAllData(scope || "purchases");
            }}
            onRefreshData={loadAllData}
          />
        </div>
      ) : (
        <>
      {/* 0. DESKTOP DASHBOARD VIEW */}
      {activeSubSection === "groceryDashboard" && (
        <GroceryDesktopDashboard
          sales={salesHistory}
          purchases={purchasesHistory}
          inventory={inventory}
          session={session}
          branchId={GROCERY_BRANCH_ID}
          lang={lang}
          onNavigateSection={(sec, targetDate) => {
            if (sec === "groceryGeneralCost" && targetDate) {
              setMoneyTargetDate(targetDate);
            }
            onSubSectionChange?.(sec);
          }}
          onNewStockIn={handleOpenCreatePurchase}
        />
      )}

      {/* 1. POS REGISTER VIEW */}
      {activeSubSection === "groceryPos" && (
        <GroceryDesktopPos
          products={products}
          categories={categories}
          paymentMethods={paymentMethods}
          invMap={invMap}
          cart={cart}
          cartTotals={cartTotals}
          nextSaleId={nextSaleId}
          editingPosSaleOrderNo={editingPosSaleOrderNo}
          customerName={customerName}
          onCustomerNameChange={setCustomerName}
          selectedPaymentMethod={selectedPaymentMethod}
          onSelectPaymentMethod={handleSelectPaymentMethod}
          onOpenAddPaymentModal={() => setIsAddPaymentModalOpen(true)}
          paidAmountStr={paidAmountStr}
          onPaidAmountChange={(val) => {
            setIsPaidManuallyEdited(true);
            setPaidAmountStr(val);
          }}
          onSetExactCash={handleSetExactCash}
          posDiscountVal={posDiscountVal}
          onPosDiscountValChange={setPosDiscountVal}
          posDiscountMode={posDiscountMode}
          onPosDiscountModeChange={setPosDiscountMode}
          posSlipPhotos={posSlipPhotos}
          uploadingPosSlip={uploadingPosSlip}
          onUploadPosSlipPhotos={handleUploadPosSlipPhotos}
          onRemovePosSlipPhoto={(idx) =>
            setPosSlipPhotos((prev) => prev.filter((_, i) => i !== idx))
          }
          onOpenLightbox={(url) => setLightboxImageUrl(url)}
          onOpenProductPhotoModal={openProductPhotoModal}
          onAddToCart={handleAddToCart}
          onUpdateCartQty={handleUpdateCartQty}
          onSetCartQty={handleSetCartQty}
          onRemoveCartItem={(productId) =>
            setCart((prev) => prev.filter((p) => p.product_id !== productId))
          }
          onClearCart={() => {
            setCart([]);
            setEditingPosSaleOrderNo(null);
            setEditingPosSaleMeta(null);
            setPosDiscountVal(0);
            setPosDiscountMode("amount");
            setCustomerName("");
            setPosSlipPhotos([]);
            setIsPaidManuallyEdited(false);
            setPaidAmountStr("");
          }}
          onCheckout={handleCheckout}
          submitting={submitting}
          lang={lang}
          selectedCategory={selectedCategory}
          onSelectedCategoryChange={setSelectedCategory}
        />
      )}

      {/* 3. INVENTORY SPREADSHEET TABLE VIEW (AWS-Style Split Inspector) */}
      {activeSubSection === "groceryInventory" && (
        <div className="flex-1 flex flex-col overflow-hidden w-full">
          <div className="flex-1 overflow-y-auto p-4 space-y-3 w-full">
            {/* Header & Controls */}
            <div className="space-y-3 border-b border-border/60 bg-bg-base pb-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <h2 className="text-base font-bold text-text-primary">Inventory</h2>
                  <span className="text-[11px] text-text-muted">
                    Click any row to inspect details below
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {/* Toolbar Actions Dropdown */}
                  <div className="relative">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={selectedProductIds.length === 0}
                      onClick={() => setActionsMenuOpen((prev) => !prev)}
                      className="h-9 px-3 text-xs gap-1.5 cursor-pointer"
                    >
                      <span>Actions {selectedProductIds.length > 0 ? `(${selectedProductIds.length})` : ""}</span>
                      <ChevronDownIcon className="w-3.5 h-3.5" />
                    </Button>
                    {actionsMenuOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-20"
                          onClick={() => setActionsMenuOpen(false)}
                        />
                        <div className="absolute right-0 mt-1 w-52 rounded-xl border border-border bg-bg-base shadow-xl z-30 py-1 text-xs">
                          <button
                            type="button"
                            disabled={selectedProductIds.length !== 1}
                            onClick={() => {
                              const prodMeta = products.find(
                                (p) => p.id === selectedProductIds[0],
                              );
                              setActionsMenuOpen(false);
                              if (prodMeta) handleOpenEditProduct(prodMeta);
                            }}
                            className="w-full text-left px-3 py-2 hover:bg-bg-subtle disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-between cursor-pointer"
                          >
                            <span>Edit Product</span>
                            {selectedProductIds.length !== 1 && (
                              <span className="text-[10px] text-text-muted">Select 1</span>
                            )}
                          </button>
                          <div className="my-1 border-t border-border/60" />
                          <button
                            type="button"
                            onClick={() => {
                              setActionsMenuOpen(false);
                              if (selectedProductIds.length === 1) {
                                const prod = products.find((p) => p.id === selectedProductIds[0]);
                                if (prod) {
                                  handleDeleteProduct(prod);
                                  return;
                                }
                              }
                              handleOpenBatchDelete("products");
                            }}
                            className="w-full text-left px-3 py-2 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 font-medium cursor-pointer"
                          >
                            Delete Stock {selectedProductIds.length > 1 ? `(${selectedProductIds.length})` : ""}
                          </button>
                        </div>
                      </>
                    )}
                  </div>

                  <Button
                    size="sm"
                    variant="primary"
                    onClick={handleOpenCreateProduct}
                    className="h-9 px-3.5 text-xs gap-1.5 font-semibold cursor-pointer"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    New Product
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setNewCategoryName("");
                      setIsAddCategoryModalOpen(true);
                    }}
                    className="h-9 px-3 text-xs gap-1.5 cursor-pointer"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    Add Category
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={loadAllData}
                    disabled={loading}
                    className="h-9 px-3 text-xs gap-1.5 cursor-pointer"
                  >
                    {loading ? <Spinner className="w-3.5 h-3.5" /> : <RefreshIcon className="w-3.5 h-3.5" />}
                    <span>Refresh</span>
                  </Button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted pointer-events-none" />
                  <input
                    type="text"
                    value={inventorySearch}
                    onChange={(e) => setInventorySearch(e.target.value)}
                    placeholder="Search products, item code, category, or supplier..."
                    className="w-full rounded-xl border border-border bg-bg-subtle h-9 pl-9 pr-9 text-xs text-text-primary placeholder:text-text-muted focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/20 transition-colors"
                  />
                  {inventorySearch && (
                    <button
                      type="button"
                      onClick={() => setInventorySearch("")}
                      aria-label="Clear inventory search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-base flex items-center justify-center cursor-pointer transition-colors"
                    >
                      <XIcon className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Category Filter Pills */}
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
                <button
                  type="button"
                  onClick={() => setInventoryCategory("ALL")}
                  className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                    inventoryCategory === "ALL"
                      ? "bg-brand text-white shadow-xs font-semibold"
                      : "bg-bg-subtle text-text-secondary border border-border/60 hover:bg-bg-raised hover:text-text-primary"
                  }`}
                >
                  <span>All Products</span>
                  <span className="font-mono tabular-nums text-[11px] opacity-80">
                    ({inventorySummary.total})
                  </span>
                </button>
                {categories.map((c) => {
                  const cCount = inventorySummary.categoryCounts.get(c.name) ?? 0;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setInventoryCategory(c.name)}
                      className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                        inventoryCategory === c.name
                          ? "bg-brand text-white shadow-xs font-semibold"
                          : "bg-bg-subtle text-text-secondary border border-border/60 hover:bg-bg-raised hover:text-text-primary"
                      }`}
                    >
                      <span>{c.name}</span>
                      <span className="font-mono tabular-nums text-[11px] opacity-75">
                        ({cCount})
                      </span>
                    </button>
                  );
                })}
              </div>
              {/* Status Filter Pills + Compact Totals */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  {(
                    [
                      { key: "ALL", label: "All Status", count: inventorySummary.total, activeCls: "bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900" },
                      { key: "LOW", label: "Low Stock", count: inventorySummary.low, activeCls: "bg-amber-600 text-white" },
                      { key: "OUT", label: "Out of Stock", count: inventorySummary.out, activeCls: "bg-rose-600 text-white" },
                      { key: "EXPIRING", label: "Expiring Soon", count: inventorySummary.expiring, activeCls: "bg-amber-600 text-white" },
                      { key: "EXPIRED", label: "Expired", count: inventorySummary.expired, activeCls: "bg-rose-600 text-white" },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.key}
                      type="button"
                      onClick={() => setInventoryStatusFilter(st.key)}
                      className={`h-7 px-2.5 rounded-lg text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                        inventoryStatusFilter === st.key
                          ? st.activeCls
                          : "bg-bg-subtle text-text-muted border border-border/60 hover:text-text-primary"
                      }`}
                    >
                      <span>{st.label}</span>
                      <span className="font-mono tabular-nums opacity-80">({st.count})</span>
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                  <span className="h-7 px-2.5 rounded-lg bg-bg-subtle border border-border/60 text-text-secondary inline-flex items-center gap-1.5 font-medium">
                    <span>Total Products</span>
                    <strong className="font-mono tabular-nums text-text-primary">{inventorySummary.total}</strong>
                  </span>
                  <span className="h-7 px-2.5 rounded-lg bg-brand/10 border border-brand/20 text-text-secondary inline-flex items-center gap-1.5 font-medium">
                    <span>Total Stock Value</span>
                    <strong className="font-mono tabular-nums text-brand">{formatMoneyKs(inventorySummary.totalValue)}</strong>
                  </span>
                </div>
              </div>
            </div>

            {/* 2-Tier Grouped 17-Column Inventory Table (Dual-Unit Box/Piece Breakdown, 1:1 aligned) */}
            <TableContainer
              className={`${
                inspectedProductId !== null ? "max-h-[calc(100vh-500px)] min-h-[200px]" : "max-h-[calc(100vh-220px)]"
              } shadow-xs`}
            >
              <Thead className="sticky top-0 z-10 bg-brand-subtle">
                <Tr>
                  <Th rowSpan={2} className="w-10 min-w-[40px] text-center">
                    <input
                      type="checkbox"
                      checked={
                        pagedInventory.length > 0 &&
                        pagedInventory.every((i) => selectedProductIdSet.has(i.product_id))
                      }
                      onChange={(e) => {
                        if (e.target.checked) {
                          const pageIds = pagedInventory.map((i) => i.product_id);
                          setSelectedProductIds((prev) => Array.from(new Set([...prev, ...pageIds])));
                        } else {
                          const pageIds = new Set(pagedInventory.map((i) => i.product_id));
                          setSelectedProductIds((prev) => prev.filter((id) => !pageIds.has(id)));
                        }
                      }}
                      className="rounded border-border text-brand focus:ring-brand"
                    />
                  </Th>
                  <Th rowSpan={2} className="w-12 min-w-[48px] text-center">#</Th>
                  <Th rowSpan={2} className="min-w-[120px]">Item Code</Th>
                  <Th rowSpan={2} className="min-w-[200px]">Product</Th>
                  <Th rowSpan={2} className="min-w-[120px]">Category</Th>
                  <Th rowSpan={2} className="min-w-[130px]">Supplier</Th>
                  <Th rowSpan={2} className="min-w-[110px]">In 1 Box</Th>
                  <Th colSpan={2} className="text-center border-b border-border/60">Stock Quantity</Th>
                  <Th colSpan={2} className="text-center border-b border-border/60">Buying Price</Th>
                  <Th colSpan={2} className="text-center border-b border-border/60">Selling Price</Th>
                  <Th rowSpan={2} className="min-w-[130px] text-right">Stock Value</Th>
                  <Th rowSpan={2} className="min-w-[150px]">Last Stock In</Th>
                  <Th rowSpan={2} className="min-w-[85px] text-center">Photo</Th>
                </Tr>
                <Tr>
                  <Th className="min-w-[90px] text-right font-medium text-[11px]">Box</Th>
                  <Th className="min-w-[90px] text-right font-medium text-[11px]">Piece</Th>
                  <Th className="min-w-[120px] text-right font-medium text-[11px]">Box</Th>
                  <Th className="min-w-[120px] text-right font-medium text-[11px]">Piece</Th>
                  <Th className="min-w-[120px] text-right font-medium text-[11px]">Box</Th>
                  <Th className="min-w-[120px] text-right font-medium text-[11px]">Piece</Th>
                </Tr>
              </Thead>
              <Tbody>
                {pagedInventory.length === 0 ? (
                  <Tr>
                    <Td colSpan={16} className="py-12 text-center">
                      <div className="flex flex-col items-center justify-center gap-2 text-text-muted">
                        <div className="w-11 h-11 rounded-2xl bg-bg-subtle border border-border flex items-center justify-center">
                          <PackageIcon className="w-5 h-5" />
                        </div>
                        <p className="text-sm font-semibold text-text-primary">No inventory items found</p>
                        <p className="text-xs text-text-muted">
                          {inventorySearch || inventoryCategory !== "ALL" || inventoryStatusFilter !== "ALL"
                            ? "Try adjusting your search or filter pills."
                            : "Create your first product or record a Stock In order."}
                        </p>
                        <div className="flex items-center gap-2 mt-1">
                          {(inventorySearch || inventoryCategory !== "ALL" || inventoryStatusFilter !== "ALL") && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setInventorySearch("");
                                setInventoryCategory("ALL");
                                setInventoryStatusFilter("ALL");
                              }}
                              className="h-8 text-xs cursor-pointer"
                            >
                              Reset Filters
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={handleOpenCreateProduct}
                            className="h-8 text-xs gap-1 cursor-pointer"
                          >
                            <PlusIcon className="w-3.5 h-3.5" />
                            New Product
                          </Button>
                        </div>
                      </div>
                    </Td>
                  </Tr>
                ) : (
                pagedInventory.map((item, idx) => {
                  const isInspected = inspectedProductId === item.product_id;
                  const isChecked = selectedProductIdSet.has(item.product_id);
                  const itemMode = resolveUnitMode(item.unit_mode, item.pieces_per_box);
                  const uPerBox = Math.max(1, item.pieces_per_box || 1);
                  const totalUnits = item.boxes_in_stock * uPerBox + item.pieces_in_stock;
                  const isOut = totalUnits <= 0;
                  const isLow = !isOut && isLowStockItem(totalUnits, uPerBox, LOW_STOCK_BOX_THRESHOLD);
                  const qtyTextCls = isOut
                    ? "text-rose-600 dark:text-rose-400"
                    : isLow
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-text-primary";

                  return (
                    <Tr
                      key={item.product_id}
                      onClick={() =>
                        setInspectedProductId((prev) =>
                          prev === item.product_id ? null : item.product_id,
                        )
                      }
                      className={`cursor-pointer transition-colors ${
                        isChecked || isInspected
                          ? "bg-brand/[0.08] hover:bg-brand/[0.12]"
                          : "hover:bg-bg-subtle/60"
                      }`}
                    >
                      <Td className="text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedProductIds((prev) => [...prev, item.product_id]);
                            } else {
                              setSelectedProductIds((prev) => prev.filter((id) => id !== item.product_id));
                            }
                          }}
                          className="rounded border-border text-brand focus:ring-brand"
                        />
                      </Td>
                      <Td className="text-center font-mono text-xs text-text-primary">
                        {(inventoryPage - 1) * PAGE_SIZE + idx + 1}
                      </Td>
                      <Td className="font-mono font-bold text-xs text-text-primary">
                        {item.stock_code || "-"}
                      </Td>
                      <Td className="text-xs text-text-primary">
                        <div className="flex items-center gap-2">
                          <div onClick={(e) => e.stopPropagation()}>
                            <GroceryPhotoThumbnail
                              url={item.image_url}
                              onClick={() => openProductPhotoModalByProductId(item.product_id, item.product_name)}
                              title={`Product Photo: ${item.product_name}`}
                            />
                          </div>
                          <span className="font-medium">{item.product_name}</span>
                        </div>
                      </Td>
                      <Td className="text-xs text-text-primary">
                        {item.category_name || "General"}
                      </Td>
                      <Td className="text-xs text-text-primary">
                        {item.supplier_name || "-"}
                      </Td>
                      <Td className="font-mono tabular-nums text-xs text-text-primary">
                        {itemMode === "BOX"
                          ? "Box Only"
                          : itemMode === "PIECE"
                          ? "Pcs Only"
                          : `${item.pieces_per_box} pcs in 1 box`}
                      </Td>
                      <Td className={`text-right font-mono tabular-nums text-xs font-semibold ${qtyTextCls}`}>
                        {item.boxes_in_stock ?? 0}
                      </Td>
                      <Td className={`text-right font-mono tabular-nums text-xs font-semibold ${qtyTextCls}`}>
                        {item.pieces_in_stock ?? 0}
                      </Td>
                      <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                        {formatMoneyKs(item.buying_price_box || 0)}
                      </Td>
                      <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                        {formatMoneyKs(item.buying_price_piece || 0)}
                      </Td>
                      <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                        {formatMoneyKs(item.selling_price_box || 0)}
                      </Td>
                      <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                        {formatMoneyKs(item.selling_price_piece || 0)}
                      </Td>
                      <Td className="text-right font-mono tabular-nums text-xs text-text-primary font-semibold text-brand">
                        {formatMoneyKs(item.total_stock_value || 0)}
                      </Td>
                      <Td className="font-mono text-xs text-text-primary whitespace-nowrap">
                        {formatTimestamp(item.last_inbound_time)}
                      </Td>
                      <Td className="text-center" onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-center">
                          <GroceryPhotoThumbnail
                            url={item.inventory_image_url}
                            onClick={() => openInventoryPhotoModal(item)}
                            title={`Audit Photo: ${item.product_name}`}
                          />
                        </div>
                      </Td>
                    </Tr>
                  );
                })
                )}

                {/* Excel Spreadsheet Totals Footer Row (16 columns: 7 + 1 + 1 + 2 + 2 + 1 + 2) */}
                <Tr className="bg-bg-subtle border-t-2 border-border font-semibold">
                  <Td colSpan={7} className="text-xs text-text-primary">
                    Total ({filteredInventory.length} items)
                  </Td>
                  <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                    {inventoryTotals.boxes}
                  </Td>
                  <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                    {inventoryTotals.pieces}
                  </Td>
                  <Td colSpan={2} />
                  <Td colSpan={2} />
                  <Td className="text-right font-mono tabular-nums text-xs text-text-primary text-brand">
                    {formatMoneyKs(inventoryTotals.val)}
                  </Td>
                  <Td colSpan={2} />
                </Tr>
              </Tbody>
            </TableContainer>

            {/* Pagination */}
            <div className="pt-2">
              <Pagination
                page={inventoryPage}
                pageSize={PAGE_SIZE}
                totalItems={filteredInventory.length}
                totalPages={Math.max(1, Math.ceil(filteredInventory.length / PAGE_SIZE))}
                onPageChange={setInventoryPage}
              />
            </div>
          </div>

          {/* AWS-Style Bottom Inspector Panel (Resizable, Streamlined) */}
          {inspectedProductDetails && (() => {
            const { inspectedItem, itemPurchases, itemSales, itemMovements } = inspectedProductDetails;

            return renderBottomInspectorShell(
              [
                { id: "overview", label: "Product & Stock" },
                { id: "purchases", label: `Purchases (${itemPurchases.length})` },
                { id: "sales", label: `Sales (${itemSales.length})` },
                { id: "movements", label: `Stock Movement (${itemMovements.length})` },
              ] as const,
              inspectorTab,
              setInspectorTab,
              () => setInspectedProductId(null),
              <>
                {inspectorTab === "overview" && renderProductStockCards(inspectedItem)}

                  {/* Tab 2: Purchases (Mirrors main Purchases table + Edit button) */}
                  {inspectorTab === "purchases" && (
                    itemPurchases.length === 0 ? (
                      <div className="p-8 text-center text-xs text-text-muted bg-bg-base rounded-xl border border-border shadow-xs">
                        No purchase records found for this product.
                      </div>
                    ) : (
                      <TableContainer className="shadow-xs border border-border rounded-lg bg-bg-base overflow-x-auto">
                        <Thead className="bg-brand-subtle sticky top-0 z-10">
                          <Tr>
                            <Th className="w-12 min-w-[48px] text-center">#</Th>
                            <Th className="min-w-[110px]">Purchase No.</Th>
                            <Th className="min-w-[160px]">Date &amp; Time</Th>
                            <Th className="min-w-[110px]">Item Code</Th>
                            <Th className="min-w-[180px]">Product</Th>
                            <Th className="min-w-[120px]">Category</Th>
                            <Th className="min-w-[120px]">Supplier</Th>
                            <Th className="min-w-[100px]">In 1 Box</Th>
                            <Th className="min-w-[100px] text-right">Boxes In</Th>
                            <Th className="min-w-[100px] text-right">Pieces In</Th>
                            <Th className="min-w-[130px] text-right">Buying Price / Box</Th>
                            <Th className="min-w-[130px] text-right">Buying Price / Piece</Th>
                            <Th className="min-w-[130px] text-right">Goods Cost</Th>
                            <Th className="min-w-[130px] text-right">Shipping Cost</Th>
                            <Th className="min-w-[130px] text-right">Total Cost</Th>
                            <Th className="min-w-[110px]">MFG Date</Th>
                            <Th className="min-w-[110px]">EXP Date</Th>
                            <Th className="min-w-[85px] text-center">Photo</Th>
                            <Th className="w-16 min-w-[64px] text-center">Edit</Th>
                          </Tr>
                        </Thead>
                        <Tbody>
                          {itemPurchases.map((p, idx) => (
                            <Tr key={p.id}>
                              <Td className="text-center font-mono text-xs">{idx + 1}</Td>
                              <Td className="font-mono font-bold text-xs text-text-primary">
                                {p.purchase_order_no || formatGroceryPurchaseNo(p.id, p.purchase_date || p.created_at)}
                              </Td>
                              <Td className="font-mono text-xs">{formatTimestamp(p.created_at)}</Td>
                              <Td className="font-mono font-bold text-xs text-text-primary">{p.stock_code || "-"}</Td>
                              <Td className="text-xs">
                                <div className="flex items-center gap-2">
                                  <GroceryPhotoThumbnail
                                    url={p.image_url}
                                    onClick={() => openProductPhotoModalByProductId(p.product_id, p.product_name)}
                                    title={`Product Photo: ${p.product_name}`}
                                  />
                                  <span>{p.product_name}</span>
                                </div>
                              </Td>
                              <Td className="text-xs">{p.category_name || "General"}</Td>
                              <Td className="text-xs">{p.supplier_name}</Td>
                              <Td className="font-mono text-xs">{p.pieces_per_box} Pieces</Td>
                              <Td className="text-right font-mono tabular-nums text-xs">{p.boxes_qty ?? 0}</Td>
                              <Td className="text-right font-mono tabular-nums text-xs">{p.pieces_qty ?? 0}</Td>
                              <Td className="text-right font-mono tabular-nums text-xs">
                                {formatMoneyKs(p.price_per_box || 0)}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs">
                                {formatMoneyKs(p.price_per_piece || 0)}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs">
                                {formatMoneyKs(getPurchaseGoodsAmount(p))}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs">
                                {formatMoneyKs(p.freight_total || 0)}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs">
                                {formatMoneyKs(p.total_landed_cost || 0)}
                              </Td>
                              <Td className="font-mono text-xs">{p.manufacture_date || "-"}</Td>
                              <Td className="font-mono text-xs">{p.expire_date || "-"}</Td>
                              <Td className="text-center">
                                <div className="flex justify-center">
                                  <GroceryPhotoThumbnail
                                    url={p.purchase_image_url}
                                    onClick={() => openPurchasePhotoModal(p)}
                                    title={`Purchase Photo: ${formatGroceryPurchaseNo(p.id, p.purchase_date || p.created_at)}`}
                                  />
                                </div>
                              </Td>
                              <Td className="text-center">
                                <button
                                  type="button"
                                  onClick={() => handleOpenEditPurchase(p)}
                                  className="p-1 rounded hover:bg-bg-subtle text-text-muted hover:text-brand transition-colors"
                                  title="Edit Purchase"
                                >
                                  <PencilIcon className="w-3.5 h-3.5" />
                                </button>
                              </Td>
                            </Tr>
                          ))}
                        </Tbody>
                      </TableContainer>
                    )
                  )}

                  {/* Tab 3: Sales (Mirrors main Sales table, read-only) */}
                  {inspectorTab === "sales" && (
                    itemSales.length === 0 ? (
                      <div className="p-8 text-center text-xs text-text-muted bg-bg-base rounded-xl border border-border shadow-xs">
                        No sales recorded for this product yet.
                      </div>
                    ) : (
                      <TableContainer className="shadow-xs border border-border rounded-lg bg-bg-base overflow-x-auto">
                        <Thead className="bg-brand-subtle sticky top-0 z-10">
                          <Tr>
                            <Th rowSpan={2} className="w-12 min-w-[48px] text-center">#</Th>
                            <Th rowSpan={2} className="min-w-[110px]">Sale No.</Th>
                            <Th rowSpan={2} className="min-w-[160px]">Date &amp; Time</Th>
                            <Th rowSpan={2} className="min-w-[110px]">Item Code</Th>
                            <Th rowSpan={2} className="min-w-[180px]">Product</Th>
                            <Th rowSpan={2} className="min-w-[120px]">Category</Th>
                            <Th colSpan={2} className="text-center border-b border-border/60">Quantity Sold</Th>
                            <Th colSpan={2} className="text-center border-b border-border/60">Selling Price</Th>
                            <Th colSpan={2} className="text-center border-b border-border/60">Sales Amount</Th>
                            <Th rowSpan={2} className="min-w-[120px] text-right">Total Sales Amount</Th>
                            <Th rowSpan={2} className="min-w-[120px]">Payment Method</Th>
                          </Tr>
                          <Tr>
                            <Th className="min-w-[80px] text-right font-medium text-[11px]">Box</Th>
                            <Th className="min-w-[80px] text-right font-medium text-[11px]">Piece</Th>
                            <Th className="min-w-[120px] text-right font-medium text-[11px]">Box</Th>
                            <Th className="min-w-[120px] text-right font-medium text-[11px]">Piece</Th>
                            <Th className="min-w-[120px] text-right font-medium text-[11px]">Box</Th>
                            <Th className="min-w-[120px] text-right font-medium text-[11px]">Piece</Th>
                          </Tr>
                        </Thead>
                        <Tbody>
                          {itemSales.map((s, idx) => (
                            <Tr key={s.id}>
                              <Td className="text-center font-mono text-xs">{idx + 1}</Td>
                              <Td className="font-mono font-bold text-xs text-text-primary">
                                {s.sale_order_no || formatGrocerySaleNo(s.id, s.sale_date || s.created_at)}
                              </Td>
                              <Td className="font-mono text-xs">{formatTimestamp(s.created_at)}</Td>
                              <Td className="font-mono font-bold text-xs text-text-primary">{s.stock_code || "-"}</Td>
                              <Td className="text-xs">
                                <div className="flex items-center gap-2">
                                  <GroceryPhotoThumbnail
                                    url={s.image_url}
                                    onClick={() => openProductPhotoModalByProductId(s.product_id || 0, s.product_name)}
                                    title={`Product Photo: ${s.product_name}`}
                                  />
                                  <span>{s.product_name}</span>
                                </div>
                              </Td>
                              <Td className="text-xs">{s.category_name || "General"}</Td>
                              <Td className="text-right font-mono tabular-nums text-xs">{s.boxes_sold ?? 0}</Td>
                              <Td className="text-right font-mono tabular-nums text-xs">{s.pieces_sold ?? 0}</Td>
                              <Td className="text-right font-mono tabular-nums text-xs">
                                {formatMoneyKs(s.price_per_box || 0)}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs">
                                {formatMoneyKs(s.price_per_piece || 0)}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs">
                                {formatMoneyKs(s.boxes_sold * s.price_per_box)}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs">
                                {formatMoneyKs(s.pieces_sold * s.price_per_piece)}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs font-semibold">
                                {formatMoneyKs(s.total_amount || 0)}
                              </Td>
                              <Td className="text-xs">{s.payment_method || "Cash"}</Td>
                            </Tr>
                          ))}
                        </Tbody>
                      </TableContainer>
                    )
                  )}

                  {inspectorTab === "movements" &&
                    renderInspectorMovementsTable(itemMovements, (tab) => setInspectorTab(tab))}
                </>,
            );
          })()}
        </div>
      )}

      {/* 3. SALES SPREADSHEET TABLE VIEW (AWS-Style Split Inspector) */}
      {activeSubSection === "grocerySales" && (
        <div className="flex-1 flex flex-col overflow-hidden w-full">
          <div className="flex-1 overflow-y-auto p-4 space-y-3 w-full">
            {/* Header & Controls */}
            <div className="space-y-3 border-b border-border/60 bg-bg-base pb-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-text-primary">Sales</h2>
                  <span className="text-[11px] text-text-muted">
                    Click any row to inspect details below
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {/* Toolbar Actions Dropdown for Sales */}
                  <GroceryVoidedOrders branchId={GROCERY_BRANCH_ID} session={session} />
                  <div className="relative">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={selectedSaleIds.length === 0}
                      onClick={() => setSalesActionsMenuOpen((prev) => !prev)}
                      className="h-9 px-3 text-xs gap-1.5 cursor-pointer"
                    >
                      <span>Actions {selectedSaleIds.length > 0 ? `(${selectedSaleIds.length})` : ""}</span>
                      <ChevronDownIcon className="w-3.5 h-3.5" />
                    </Button>
                    {salesActionsMenuOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-20"
                          onClick={() => setSalesActionsMenuOpen(false)}
                        />
                        <div className="absolute right-0 mt-1 w-52 rounded-xl border border-border bg-bg-base shadow-xl z-30 py-1 text-xs">
                          {(() => {
                            const matchedOrderGroup = groupedSales.find((g) => g.ids.some((id) => selectedSaleIds.includes(id)));
                            const canEditOrder = Boolean(matchedOrderGroup && selectedSaleIds.every((id) => matchedOrderGroup.ids.includes(id)));
                            const canEditSingle = selectedSaleIds.length === 1;
                            const canEdit = canEditOrder || canEditSingle;
                            return (
                              <button
                                type="button"
                                disabled={!canEdit}
                                onClick={() => {
                                  setSalesActionsMenuOpen(false);
                                  if (matchedOrderGroup) {
                                    handleOpenEditSaleOrder(matchedOrderGroup);
                                  } else if (canEditSingle) {
                                    const sale = salesHistory.find((s) => s.id === selectedSaleIds[0]);
                                    if (sale) handleOpenEditSale(sale);
                                  }
                                }}
                                className="w-full text-left px-3 py-2 hover:bg-bg-subtle disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-between cursor-pointer"
                              >
                                <span>Edit Sale</span>
                                {!canEdit && (
                                  <span className="text-[10px] text-text-muted">Select 1 Order</span>
                                )}
                              </button>
                            );
                          })()}
                          <button
                            type="button"
                            onClick={() => {
                              setSalesActionsMenuOpen(false);
                              void handleOpenBatchDelete("sales");
                            }}
                            className="w-full text-left px-3 py-2 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 font-medium cursor-pointer"
                          >
                            Delete Sale {selectedSaleIds.length > 1 ? `(${selectedSaleIds.length})` : ""}
                          </button>
                          <div className="my-1 border-t border-border/60" />
                          {(() => {
                            const matchedOrderGroup = groupedSales.find((g) => g.ids.some((id) => selectedSaleIds.includes(id)));
                            const canPrintOrder = Boolean(matchedOrderGroup && selectedSaleIds.every((id) => matchedOrderGroup.ids.includes(id)));
                            const canPrintSingle = selectedSaleIds.length === 1;
                            const canPrint = canPrintOrder || canPrintSingle;
                            return (
                              <button
                                type="button"
                                disabled={!canPrint}
                                onClick={() => {
                                  setSalesActionsMenuOpen(false);
                                  if (matchedOrderGroup) {
                                    triggerPrintReceipt({
                                      orderId: matchedOrderGroup.saleNo,
                                      date: formatTimestamp(matchedOrderGroup.createdAt),
                                      customer: matchedOrderGroup.customer,
                                      cashier: matchedOrderGroup.operatorName || "Cashier",
                                      paymentMethod: matchedOrderGroup.paymentMethod,
                                      items: matchedOrderGroup.items.map((it) => ({
                                        product_name: it.product_name,
                                        boxes_sold: it.boxes_sold,
                                        pieces_sold: it.pieces_sold,
                                        price_per_box: it.price_per_box,
                                        price_per_piece: it.price_per_piece,
                                      })),
                                      total: matchedOrderGroup.totalBill,
                                      paid: matchedOrderGroup.totalPaid,
                                      debt: matchedOrderGroup.totalDebt,
                                    });
                                  } else if (canPrintSingle) {
                                    const sale = salesHistory.find((s) => s.id === selectedSaleIds[0]);
                                    if (sale) {
                                      const parentGroup = groupedSales.find((g) => g.ids.includes(sale.id));
                                      if (parentGroup) {
                                        triggerPrintReceipt({
                                          orderId: parentGroup.saleNo,
                                          date: formatTimestamp(parentGroup.createdAt),
                                          customer: parentGroup.customer,
                                          cashier: parentGroup.operatorName || "Cashier",
                                          paymentMethod: parentGroup.paymentMethod,
                                          items: parentGroup.items.map((it) => ({
                                            product_name: it.product_name,
                                            boxes_sold: it.boxes_sold,
                                            pieces_sold: it.pieces_sold,
                                            price_per_box: it.price_per_box,
                                            price_per_piece: it.price_per_piece,
                                          })),
                                          total: parentGroup.totalBill,
                                          paid: parentGroup.totalPaid,
                                          debt: parentGroup.totalDebt,
                                        });
                                      } else {
                                        triggerPrintReceipt({
                                          orderId: formatGrocerySaleNo(sale.id, sale.sale_date || sale.created_at),
                                          date: formatTimestamp(sale.created_at),
                                          customer: sale.customer_name || "Walk-in",
                                          cashier: sale.operator_name,
                                          paymentMethod: sale.payment_method,
                                          items: [
                                            {
                                              product_name: sale.product_name,
                                              boxes_sold: sale.boxes_sold,
                                              pieces_sold: sale.pieces_sold,
                                              price_per_box: sale.price_per_box,
                                              price_per_piece: sale.price_per_piece,
                                            },
                                          ],
                                          total: sale.total_amount,
                                          paid: sale.paid_amount,
                                          debt: sale.debt_amount || 0,
                                        });
                                      }
                                    }
                                  }
                                }}
                                className="w-full text-left px-3 py-2 hover:bg-bg-subtle disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-between cursor-pointer"
                              >
                                <span>Print Receipt</span>
                                {!canPrint && (
                                  <span className="text-[10px] text-text-muted">Select 1 Order</span>
                                )}
                              </button>
                            );
                          })()}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Sales Search & Filters Bar (2-Tier) */}
              <div className="space-y-2">
                {/* Tier 1: Wide Spacious Search Bar + Refresh */}
                <div className="flex items-center gap-2 text-xs">
                  <div className="relative min-w-0 flex-1">
                    <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted pointer-events-none" />
                    <input
                      type="text"
                      value={salesSearch}
                      onChange={(e) => setSalesSearch(e.target.value)}
                      placeholder="Search sales by product, customer, or item code..."
                      className="w-full rounded-xl border border-border bg-bg-subtle h-9 pl-9 pr-9 text-xs text-text-primary placeholder:text-text-muted focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/20 transition-colors"
                    />
                    {salesSearch && (
                      <button
                        type="button"
                        onClick={() => setSalesSearch("")}
                        aria-label="Clear sales search"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-base flex items-center justify-center cursor-pointer transition-colors"
                      >
                        <XIcon className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={loadAllData}
                    disabled={loading}
                    className="h-9 px-3 gap-1.5 text-xs font-medium shrink-0 cursor-pointer"
                  >
                    <RefreshIcon className="w-3.5 h-3.5" />
                    Refresh
                  </Button>
                </div>

                {/* Tier 2: Date Filters & Payment Method Filters */}
                <div className="flex items-center gap-2 flex-wrap text-xs">
                  {/* Date Presets */}
                  <div className="flex items-center gap-1.5 overflow-x-auto">
                    {(["ALL", "TODAY", "SINGLE", "RANGE"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => {
                          setSalesDateMode(mode);
                          if (mode === "SINGLE" && !salesSingleDate) setSalesSingleDate(getTodayDateStr());
                          if (mode === "RANGE") {
                            if (!salesStartDate) setSalesStartDate(getTodayDateStr());
                            if (!salesEndDate) setSalesEndDate(getTodayDateStr());
                          }
                        }}
                        className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          salesDateMode === mode
                            ? "bg-brand text-white shadow-xs font-semibold"
                            : "bg-bg-subtle text-text-secondary border border-border/60 hover:bg-bg-raised hover:text-text-primary"
                        }`}
                      >
                        {mode === "ALL" ? "All" : mode === "TODAY" ? "Today" : mode === "SINGLE" ? "Single Date" : "Range"}
                      </button>
                    ))}
                  </div>

                  {/* Single Date Picker */}
                  {salesDateMode === "SINGLE" && (
                    <input
                      type="date"
                      value={salesSingleDate}
                      onChange={(e) => setSalesSingleDate(e.target.value)}
                      className="rounded-xl border border-border bg-bg-subtle h-8 px-2.5 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                    />
                  )}

                  {/* Date Range Pickers */}
                  {salesDateMode === "RANGE" && (
                    <div className="flex items-center gap-1.5 text-xs text-text-muted">
                      <input
                        type="date"
                        value={salesStartDate}
                        onChange={(e) => setSalesStartDate(e.target.value)}
                        className="rounded-xl border border-border bg-bg-subtle h-8 px-2 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                      />
                      <span>to</span>
                      <input
                        type="date"
                        value={salesEndDate}
                        onChange={(e) => setSalesEndDate(e.target.value)}
                        className="rounded-xl border border-border bg-bg-subtle h-8 px-2 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                      />
                    </div>
                  )}

                  {/* Separator */}
                  <span className="text-border">|</span>

                  {/* Payment Method Filter */}
                  <div className="flex items-center gap-1.5 overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => setSalesPaymentFilter("ALL")}
                      className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        salesPaymentFilter === "ALL"
                          ? "bg-brand text-white shadow-xs font-semibold"
                          : "bg-bg-subtle text-text-secondary border border-border/60 hover:bg-bg-raised hover:text-text-primary"
                      }`}
                    >
                      All Methods
                    </button>
                    {allSalesPaymentOptions.map((pm) => (
                      <button
                        key={pm}
                        type="button"
                        onClick={() => setSalesPaymentFilter(pm)}
                        className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          salesPaymentFilter === pm
                            ? "bg-brand text-white shadow-xs font-semibold"
                            : "bg-bg-subtle text-text-secondary border border-border/60 hover:bg-bg-raised hover:text-text-primary"
                        }`}
                      >
                        {pm}
                      </button>
                    ))}
                  </div>

                  {/* Reset Filters */}
                  {(salesSearch || salesPaymentFilter !== "ALL" || salesDateMode !== "ALL") && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSalesSearch("");
                        setSalesPaymentFilter("ALL");
                        setSalesDateMode("ALL");
                      }}
                      className="h-8 text-xs text-text-muted hover:text-text-primary px-2.5 cursor-pointer"
                    >
                      Reset
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {/* 2-Tier Grouped 15-Column Sales Table (Dual-Unit Box/Piece Breakdown, 1:1 aligned) */}
            <TableContainer
              className={`${
                inspectedSaleId !== null ? "max-h-[calc(100vh-500px)] min-h-[200px]" : "max-h-[calc(100vh-190px)]"
              } shadow-xs`}
            >
              <Thead className="sticky top-0 z-10 bg-brand-subtle">
                <Tr>
                  <Th rowSpan={2} className="w-10 min-w-[40px] text-center">
                    <input
                      type="checkbox"
                      checked={pagedGroupedSales.length > 0 && pagedGroupedSales.every((g) => g.ids.every((id) => selectedSaleIdSet.has(id)))}
                      onChange={(e) => {
                        const pageIds = pagedGroupedSales.flatMap((g) => g.ids);
                        if (e.target.checked) {
                          setSelectedSaleIds((prev) => Array.from(new Set([...prev, ...pageIds])));
                        } else {
                          const idSet = new Set(pageIds);
                          setSelectedSaleIds((prev) => prev.filter((id) => !idSet.has(id)));
                        }
                      }}
                      className="rounded border-border text-brand focus:ring-brand"
                    />
                  </Th>
                  <Th rowSpan={2} className="w-12 min-w-[48px] text-center">#</Th>
                  <Th rowSpan={2} className="min-w-[110px]">Sale No.</Th>
                  <Th rowSpan={2} className="min-w-[170px]">Date & Time</Th>
                  <Th rowSpan={2} className="min-w-[140px]">Customer</Th>
                  <Th rowSpan={2} className="min-w-[120px]">Item Code</Th>
                  <Th rowSpan={2} className="min-w-[180px]">Product</Th>
                  <Th rowSpan={2} className="min-w-[130px]">Category</Th>
                  <Th colSpan={2} className="text-center border-b border-border/60">Quantity Sold</Th>
                  <Th colSpan={2} className="text-center border-b border-border/60">Selling Price</Th>
                  <Th colSpan={2} className="text-center border-b border-border/60">Sales Amount</Th>
                  <Th rowSpan={2} className="min-w-[120px] text-right">Item Amount</Th>
                  <Th rowSpan={2} className="min-w-[130px] text-right">Shown Items Total</Th>
                  <Th rowSpan={2} className="min-w-[110px] text-right">Debt</Th>
                  <Th rowSpan={2} className="min-w-[120px]">Payment Method</Th>
                  <Th rowSpan={2} className="min-w-[90px] text-center">Photo</Th>
                </Tr>
                <Tr>
                  <Th className="min-w-[80px] text-right font-medium text-[11px]">Box</Th>
                  <Th className="min-w-[80px] text-right font-medium text-[11px]">Piece</Th>
                  <Th className="min-w-[130px] text-right font-medium text-[11px]">Box</Th>
                  <Th className="min-w-[130px] text-right font-medium text-[11px]">Piece</Th>
                  <Th className="min-w-[130px] text-right font-medium text-[11px]">Box</Th>
                  <Th className="min-w-[130px] text-right font-medium text-[11px]">Piece</Th>
                </Tr>
              </Thead>
              <Tbody>
                {pagedDateGroupedSales.length === 0 ? (
                  <Tr>
                    <Td colSpan={19} className="py-12 text-center">
                      <div className="flex flex-col items-center justify-center gap-2 text-text-muted">
                        <div className="w-11 h-11 rounded-2xl bg-bg-subtle border border-border flex items-center justify-center">
                          <PackageIcon className="w-5 h-5" />
                        </div>
                        <p className="text-sm font-semibold text-text-primary">No sales records found</p>
                        <p className="text-xs text-text-muted">
                          {salesSearch || salesPaymentFilter !== "ALL" || salesDateMode !== "ALL"
                            ? "Try adjusting your search or filter selection."
                            : "Completed sales from POS will appear here."}
                        </p>
                      </div>
                    </Td>
                  </Tr>
                ) : (
                pagedDateGroupedSales.map((dateGroup, dateIdx) => (
                  <React.Fragment key={`date-group-${dateGroup.date}`}>
                    {/* Date Section Header Row (Spacious & Soft Tint) */}
                    <Tr className={`${dateIdx > 0 ? "border-t-4 border-bg-base" : ""} bg-slate-100/90 dark:bg-slate-800/80 border-b border-border select-none`}>
                      <Td colSpan={19} className="py-3 px-3 text-xs font-bold text-text-primary">
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="flex items-center gap-2">
                            <span className="font-mono font-bold text-text-primary text-[13px]">{dateGroup.date}</span>
                            {dateGroup.date === getTodayDateStr() && (
                              <span className="text-[10px] px-2 py-0.5 rounded bg-brand/15 text-brand font-bold">Today</span>
                            )}
                          </span>
                          <span className="flex items-center gap-2 text-[11px] font-normal text-text-muted font-mono tabular-nums">
                            <span>
                              {dateGroup.orders.length} {dateGroup.orders.length === 1 ? "Order" : "Orders"} · {dateGroup.orders.reduce((sum, o) => sum + o.items.length, 0)} Items
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-brand/10 border border-brand/20 text-brand font-bold">
                              {formatMoneyKs(dateGroup.orders.reduce((sum, o) => sum + Number(o.totalBill || 0), 0))}
                            </span>
                          </span>
                        </div>
                      </Td>
                    </Tr>

                    {dateGroup.orders.map((group) => {
                      const isChecked = group.ids.every((id) => selectedSaleIdSet.has(id));
                      const isInspected = inspectedSaleId !== null && group.ids.includes(inspectedSaleId);
                      const pageOffsetIdx = pagedGroupedSales.indexOf(group);
                      const orderDisplayIdx = (salesPage - 1) * PAGE_SIZE + (pageOffsetIdx >= 0 ? pageOffsetIdx : 0) + 1;

                      return (
                        <React.Fragment key={group.orderKey}>
                          {/* Multi-product line rows: order-level fields rowSpan merged on 1st line */}
                          {group.items.map((item, itemIdx) => (
                            <Tr
                              key={item.id}
                              onClick={() =>
                                setInspectedSaleId((prev) => (prev === item.id ? null : item.id))
                              }
                              className={`cursor-pointer transition-colors ${
                                selectedSaleIdSet.has(item.id) || isInspected
                                  ? "bg-brand/[0.08] hover:bg-brand/[0.12]"
                                  : "hover:bg-bg-subtle/60"
                              }`}
                            >
                              {itemIdx === 0 && (
                                <>
                                  <Td
                                    rowSpan={group.items.length}
                                    className="text-center align-middle bg-bg-base/80"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      onChange={(e) => {
                                        if (e.target.checked) {
                                          setSelectedSaleIds((prev) => Array.from(new Set([...prev, ...group.ids])));
                                        } else {
                                          const idSet = new Set(group.ids);
                                          setSelectedSaleIds((prev) => prev.filter((id) => !idSet.has(id)));
                                        }
                                      }}
                                      className="rounded border-border text-brand focus:ring-brand"
                                    />
                                  </Td>
                                  <Td
                                    rowSpan={group.items.length}
                                    className="text-center font-mono text-xs text-text-primary align-middle font-medium bg-bg-base/80"
                                  >
                                    {orderDisplayIdx}
                                  </Td>
                                  <Td
                                    rowSpan={group.items.length}
                                    className="font-mono font-bold text-xs text-text-primary align-middle bg-bg-base/80"
                                  >
                                    {group.saleNo}
                                  </Td>
                                  <Td
                                    rowSpan={group.items.length}
                                    className="font-mono text-xs text-text-primary whitespace-nowrap align-middle bg-bg-base/80"
                                  >
                                    {formatTimestamp(group.createdAt)}
                                  </Td>
                                  <Td
                                    rowSpan={group.items.length}
                                    className="text-xs text-text-primary whitespace-nowrap font-medium align-middle bg-bg-base/80"
                                  >
                                    {group.customer}
                                  </Td>
                                </>
                              )}
                              <Td className="font-mono font-bold text-xs text-text-primary">
                                {item.stock_code || "-"}
                              </Td>
                              <Td className="text-xs text-text-primary">
                                <div className="flex items-center gap-2">
                                  <GroceryPhotoThumbnail
                                    url={item.image_url}
                                    onClick={() => openProductPhotoModalByProductId(item.product_id || 0, item.product_name)}
                                    title={`Product Photo: ${item.product_name}`}
                                  />
                                  <span className="font-medium">{item.product_name}</span>
                                </div>
                              </Td>
                              <Td className="text-xs text-text-primary">
                                {item.category_name || "General"}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                {item.boxes_sold}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                {item.pieces_sold}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                {formatMoneyKs(item.price_per_box || 0)}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                {formatMoneyKs(item.price_per_piece || 0)}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                {formatMoneyKs((item.boxes_sold || 0) * (item.price_per_box || 0))}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                {formatMoneyKs((item.pieces_sold || 0) * (item.price_per_piece || 0))}
                              </Td>
                              <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                {formatMoneyKs(item.total_amount || 0)}
                              </Td>
                              {itemIdx === 0 && (
                                <>
                                  <Td
                                    rowSpan={group.items.length}
                                    className="text-right font-mono font-bold tabular-nums text-xs text-text-primary align-middle bg-bg-base/80"
                                  >
                                    {formatMoneyKs(group.totalBill)}
                                  </Td>
                                  <Td
                                    rowSpan={group.items.length}
                                    className={`text-right font-mono tabular-nums text-xs align-middle bg-bg-base/80 ${
                                      group.totalDebt > 0 ? "text-rose-600 font-bold" : "text-text-muted"
                                    }`}
                                  >
                                    {group.totalDebt > 0 ? formatMoneyKs(group.totalDebt) : "—"}
                                  </Td>
                                  <Td
                                    rowSpan={group.items.length}
                                    className="text-xs text-text-primary align-middle bg-bg-base/80"
                                  >
                                    {group.paymentMethod}
                                  </Td>
                                  <Td
                                    rowSpan={group.items.length}
                                    className="text-center align-middle bg-bg-base/80"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <div className="flex justify-center">
                                      {group.items[0]?.sale_image_url || (group.items[0]?.sale_image_urls && group.items[0]?.sale_image_urls.length > 0) ? (
                                        <GroceryPhotoThumbnail
                                          url={group.items[0]?.sale_image_url || group.items[0]?.sale_image_urls?.[0]}
                                          onClick={() => openSalePhotoModal(group.items[0])}
                                          title={`Payment Slip: ${group.saleNo}`}
                                        />
                                      ) : (
                                        <span className="text-text-muted text-[11px]">—</span>
                                      )}
                                    </div>
                                  </Td>
                                </>
                              )}
                            </Tr>
                          ))}
                        </React.Fragment>
                      );
                    })}
                  </React.Fragment>
                ))
                )}

              {/* Excel Spreadsheet Totals Footer Row (19 columns) */}
              <Tr className="bg-bg-subtle border-t-2 border-border font-semibold">
                <Td colSpan={8} className="text-xs text-text-primary">
                  Total ({groupedSales.length} orders · {filteredSales.length} items)
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {salesTotals.totalBoxesSold}
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {salesTotals.totalPiecesSold}
                </Td>
                <Td colSpan={2} />
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {formatMoneyKs(salesTotals.totalBoxAmount)}
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {formatMoneyKs(salesTotals.totalPieceAmount)}
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {formatMoneyKs(salesTotals.totalBill)}
                </Td>
                <Td className="text-right font-mono font-bold tabular-nums text-xs text-text-primary">
                  {formatMoneyKs(salesTotals.totalBill)}
                </Td>
                <Td
                  className={`text-right font-mono tabular-nums text-xs ${
                    salesTotals.debt > 0 ? "text-rose-600 font-bold" : "text-text-muted"
                  }`}
                >
                  {salesTotals.debt > 0 ? formatMoneyKs(salesTotals.debt) : "—"}
                </Td>
                <Td />
                <Td />
              </Tr>
            </Tbody>
          </TableContainer>

          {/* Pagination */}
          <div className="pt-2">
            <Pagination
              page={salesPage}
              pageSize={PAGE_SIZE}
              totalItems={groupedSales.length}
              totalPages={Math.max(1, Math.ceil(groupedSales.length / PAGE_SIZE))}
              onPageChange={setSalesPage}
            />
          </div>
          </div>

          {/* Sales Bottom Inspector Panel: Overall Order Summary */}
          {inspectedSaleId !== null && (() => {
            const state = saleInspector?.id === inspectedSaleId ? saleInspector : null;
            if (!state?.rows) return renderBottomInspectorShell("Sale Order", "overall", () => {}, () => setInspectedSaleId(null),
              <p role="status" className="p-3 text-sm text-text-muted">{state?.error ? `${state.error} Close and select the order again to retry.` : "Loading complete order…"}</p>);
            const inspectedGroup = groupSalesHistory(state.rows)[0];
            const inspectedSale = inspectedGroup?.items[0];
            if (!inspectedSale) return null;
            const group = inspectedGroup || {
              orderKey: `sale-${inspectedSale.id}`,
              saleNo: inspectedSale.sale_order_no || formatGrocerySaleNo(inspectedSale.id, inspectedSale.sale_date || inspectedSale.created_at),
              saleDate: inspectedSale.sale_date,
              createdAt: inspectedSale.created_at,
              customer: inspectedSale.customer_name || "Walk-in",
              paymentMethod: inspectedSale.payment_method || "Cash",
              operatorName: inspectedSale.operator_name || "",
              items: [inspectedSale],
              ids: [inspectedSale.id],
              totalBoxes: inspectedSale.boxes_sold || 0,
              totalPieces: inspectedSale.pieces_sold || 0,
              totalBoxAmount: (inspectedSale.boxes_sold || 0) * (inspectedSale.price_per_box || 0),
              totalPieceAmount: (inspectedSale.pieces_sold || 0) * (inspectedSale.price_per_piece || 0),
              totalBill: inspectedSale.total_amount || 0,
              totalPaid: inspectedSale.paid_amount || 0,
              totalDebt: inspectedSale.debt_amount || 0,
              totalProfit: inspectedSale.profit || 0,
            };

            const slips = (group.items[0]?.sale_image_urls && group.items[0].sale_image_urls.length > 0)
              ? group.items[0].sale_image_urls
              : (group.items[0]?.sale_image_url ? [group.items[0].sale_image_url] : []);

            return renderBottomInspectorShell(
              `Sale Order: ${group.saleNo}`,
              "overall",
              () => {},
              () => setInspectedSaleId(null),
              <div className="space-y-3">
                {/* Overall Properties Grid */}
                {renderAwsPropertySection("Overall Order Summary", [
                  { label: "Sale No.", value: <span className="font-mono font-bold text-text-primary">{group.saleNo}</span> },
                  { label: "Customer", value: <span className="font-semibold text-text-primary">{group.customer}</span> },
                  { label: "Date & Time", value: <span className="font-mono text-text-muted">{formatTimestamp(group.createdAt)}</span> },
                  { label: "Operator", value: <span>{group.operatorName || "Cashier"}</span> },
                  { label: "Total Bill", value: <span className="font-mono font-bold text-brand">{formatMoneyKs(group.totalBill)}</span> },
                  { label: "Payment Method", value: <span className="font-semibold">{group.paymentMethod}</span> },
                  { label: "Total Items", value: <span className="font-mono font-semibold">{group.items.length} items ({group.totalBoxes} Boxes + {group.totalPieces} Pcs)</span> },
                  {
                    label: "Payment Slips",
                    value: slips.length > 0 ? (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {slips.map((url: string, idx: number) => (
                          <GroceryPhotoThumbnail
                            key={idx}
                            url={url}
                            onClick={() => openSalePhotoModal(group.items[0], idx)}
                            title={`Slip ${idx + 1}`}
                          />
                        ))}
                      </div>
                    ) : (
                      <span className="text-text-muted">None</span>
                    ),
                  },
                ])}

                {/* Items in this Order */}
                <div className="rounded-xl border border-border bg-bg-base overflow-hidden shadow-xs">
                  <div className="px-4 py-2 border-b border-border bg-bg-subtle/50 text-[11px] font-bold text-text-primary flex items-center justify-between">
                    <span>Order Items ({group.items.length})</span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-6 text-[11px] gap-1"
                        onClick={() => handleOpenEditSaleOrder(group)}
                      >
                        <PencilIcon className="w-3 h-3" />
                        Edit Sale
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-6 text-[11px] gap-1"
                        onClick={() => {
                        triggerPrintReceipt({
                          orderId: group.saleNo,
                          date: formatTimestamp(group.createdAt),
                          customer: group.customer,
                          cashier: group.operatorName,
                          paymentMethod: group.paymentMethod,
                          items: group.items.map((it) => ({
                            product_name: it.product_name,
                            boxes_sold: it.boxes_sold,
                            pieces_sold: it.pieces_sold,
                            price_per_box: it.price_per_box,
                            price_per_piece: it.price_per_piece,
                          })),
                          total: group.totalBill,
                          paid: group.totalPaid,
                          debt: group.totalDebt,
                        });
                      }}
                    >
                      <PrinterIcon className="w-3 h-3" />
                      Print Receipt
                    </Button>
                    </div>
                  </div>
                  <TableContainer className="border-0 shadow-none rounded-none">
                    <Thead className="bg-brand-subtle">
                      <Tr>
                        <Th className="w-10">#</Th>
                        <Th>Product</Th>
                        <Th>Code</Th>
                        <Th className="text-right">Boxes</Th>
                        <Th className="text-right">Pieces</Th>
                        <Th className="text-right">Price/Box</Th>
                        <Th className="text-right">Price/Pc</Th>
                        <Th className="text-right">Total</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {group.items.map((it, idx) => (
                        <Tr key={it.id}>
                          <Td className="text-center font-mono text-xs text-text-muted">{idx + 1}</Td>
                          <Td className="text-xs font-medium text-text-primary">
                            <div className="flex items-center gap-1.5">
                              <GroceryPhotoThumbnail
                                url={it.image_url}
                                onClick={() => openProductPhotoModalByProductId(it.product_id || 0, it.product_name)}
                                title={`Product Photo: ${it.product_name}`}
                              />
                              <span>{it.product_name}</span>
                            </div>
                          </Td>
                          <Td className="font-mono text-xs">{it.stock_code || "-"}</Td>
                          <Td className="text-right font-mono text-xs">{it.boxes_sold}</Td>
                          <Td className="text-right font-mono text-xs">{it.pieces_sold}</Td>
                          <Td className="text-right font-mono text-xs">{formatMoneyKs(it.price_per_box || 0)}</Td>
                          <Td className="text-right font-mono text-xs">{formatMoneyKs(it.price_per_piece || 0)}</Td>
                          <Td className="text-right font-mono text-xs font-bold text-text-primary">{formatMoneyKs(it.total_amount || 0)}</Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </TableContainer>
                </div>
              </div>,
            );
          })()}
        </div>
      )}

      {/* 4. PURCHASES SPREADSHEET TABLE VIEW (AWS-Style Split Inspector) */}
      {activeSubSection === "groceryPurchases" && (
        <div className="flex-1 flex flex-col overflow-hidden w-full">
          <div className="flex-1 overflow-y-auto p-4 space-y-3 w-full">
            {/* Header & Controls */}
            <div className="space-y-3 border-b border-border/60 bg-bg-base pb-3">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-text-primary">Stock In (Buy Goods)</h2>
                  <span className="text-[11px] text-text-muted">
                    Click any row to inspect details below
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {/* Toolbar Actions Dropdown for Purchases */}
                  <GroceryVoidedOrders branchId={GROCERY_BRANCH_ID} session={session} />
                  <div className="relative">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={selectedPurchaseIds.length === 0}
                      onClick={() => setPurchasesActionsMenuOpen((prev) => !prev)}
                      className="h-9 px-3 text-xs gap-1.5 cursor-pointer"
                    >
                      <span>Actions {selectedPurchaseIds.length > 0 ? `(${selectedPurchaseIds.length})` : ""}</span>
                      <ChevronDownIcon className="w-3.5 h-3.5" />
                    </Button>
                    {purchasesActionsMenuOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-20"
                          onClick={() => setPurchasesActionsMenuOpen(false)}
                        />
                        <div className="absolute right-0 mt-1 w-52 rounded-xl border border-border bg-bg-base shadow-xl z-30 py-1 text-xs">
                          {(() => {
                            const selectedGroups = groupedPurchases.filter((g) =>
                              g.ids.some((id) => selectedPurchaseIds.includes(id))
                            );
                            const canEdit = selectedGroups.length === 1;
                            return (
                              <button
                                type="button"
                                disabled={!canEdit}
                                onClick={() => {
                                  const firstPur = selectedGroups[0]?.items[0];
                                  setPurchasesActionsMenuOpen(false);
                                  if (firstPur) handleOpenEditPurchase(firstPur);
                                }}
                                className="w-full text-left px-3 py-2 hover:bg-bg-subtle disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-between cursor-pointer"
                              >
                                <span>Edit Stock In</span>
                                {!canEdit && (
                                  <span className="text-[10px] text-text-muted">Select 1</span>
                                )}
                              </button>
                            );
                          })()}
                          <div className="my-1 border-t border-border/60" />
                          <button
                            type="button"
                            onClick={() => {
                              setPurchasesActionsMenuOpen(false);
                              void handleOpenBatchDelete("purchases");
                            }}
                            className="w-full text-left px-3 py-2 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 font-medium cursor-pointer"
                          >
                            Delete Purchase {selectedPurchaseIds.length > 1 ? `(${selectedPurchaseIds.length})` : ""}
                          </button>
                        </div>
                      </>
                    )}
                  </div>

                  <Button
                    size="sm"
                    variant="primary"
                    onClick={handleOpenCreatePurchase}
                    className="h-9 px-3.5 text-xs gap-1.5 font-semibold cursor-pointer"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    New Stock In
                  </Button>
                </div>
              </div>

              {/* Purchases Search & Filters Bar (2-Tier) */}
              <div className="space-y-2">
                {/* Tier 1: Wide Spacious Search Bar + Refresh */}
                <div className="flex items-center gap-2 text-xs">
                  <div className="relative min-w-0 flex-1">
                    <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted pointer-events-none" />
                    <input
                      type="text"
                      value={purchasesSearch}
                      onChange={(e) => setPurchasesSearch(e.target.value)}
                      placeholder="Search purchases by product, code, or supplier..."
                      className="w-full rounded-xl border border-border bg-bg-subtle h-9 pl-9 pr-9 text-xs text-text-primary placeholder:text-text-muted focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/20 transition-colors"
                    />
                    {purchasesSearch && (
                      <button
                        type="button"
                        onClick={() => setPurchasesSearch("")}
                        aria-label="Clear purchases search"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-base flex items-center justify-center cursor-pointer transition-colors"
                      >
                        <XIcon className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={loadAllData}
                    disabled={loading}
                    className="h-9 px-3 gap-1.5 text-xs font-medium shrink-0 cursor-pointer"
                  >
                    <RefreshIcon className="w-3.5 h-3.5" />
                    Refresh
                  </Button>
                </div>

                {/* Tier 2: Date Filters */}
                <div className="flex items-center gap-2 flex-wrap text-xs">
                  {/* Date Presets */}
                  <div className="flex items-center gap-1.5 overflow-x-auto">
                    {(["ALL", "TODAY", "SINGLE", "RANGE"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => {
                          setPurchasesDateMode(mode);
                          if (mode === "SINGLE" && !purchasesSingleDate) setPurchasesSingleDate(getTodayDateStr());
                          if (mode === "RANGE") {
                            if (!purchasesStartDate) setPurchasesStartDate(getTodayDateStr());
                            if (!purchasesEndDate) setPurchasesEndDate(getTodayDateStr());
                          }
                        }}
                        className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          purchasesDateMode === mode
                            ? "bg-brand text-white shadow-xs font-semibold"
                            : "bg-bg-subtle text-text-secondary border border-border/60 hover:bg-bg-raised hover:text-text-primary"
                        }`}
                      >
                        {mode === "ALL" ? "All" : mode === "TODAY" ? "Today" : mode === "SINGLE" ? "Single Date" : "Range"}
                      </button>
                    ))}
                  </div>

                  {/* Single Date Picker */}
                  {purchasesDateMode === "SINGLE" && (
                    <input
                      type="date"
                      value={purchasesSingleDate}
                      onChange={(e) => setPurchasesSingleDate(e.target.value)}
                      className="rounded-xl border border-border bg-bg-subtle h-8 px-2.5 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                    />
                  )}

                  {/* Date Range Pickers */}
                  {purchasesDateMode === "RANGE" && (
                    <div className="flex items-center gap-1.5 text-xs text-text-muted">
                      <input
                        type="date"
                        value={purchasesStartDate}
                        onChange={(e) => setPurchasesStartDate(e.target.value)}
                        className="rounded-xl border border-border bg-bg-subtle h-8 px-2 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                      />
                      <span>to</span>
                      <input
                        type="date"
                        value={purchasesEndDate}
                        onChange={(e) => setPurchasesEndDate(e.target.value)}
                        className="rounded-xl border border-border bg-bg-subtle h-8 px-2 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                      />
                    </div>
                  )}

                  {/* Reset Filters */}
                  {(purchasesSearch || purchasesDateMode !== "ALL") && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setPurchasesSearch("");
                        setPurchasesDateMode("ALL");
                      }}
                      className="h-8 text-xs text-text-muted hover:text-text-primary px-2.5 cursor-pointer"
                    >
                      Reset
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {/* 2-Tier Grouped 20-Column Purchases Table (Dual-Unit Box/Piece Breakdown, 1:1 aligned) */}
            <TableContainer
              className={`${
                inspectedPurchaseId !== null ? "max-h-[calc(100vh-500px)] min-h-[200px]" : "max-h-[calc(100vh-190px)]"
              } shadow-xs`}
            >
              <Thead className="sticky top-0 z-10 bg-brand-subtle">
                <Tr>
                  <Th rowSpan={2} className="w-10 min-w-[40px] text-center">
                    <input
                      type="checkbox"
                      checked={pagedGroupedPurchases.length > 0 && pagedGroupedPurchases.every((g) => g.ids.every((id) => selectedPurchaseIdSet.has(id)))}
                      onChange={(e) => {
                        const pageIds = pagedGroupedPurchases.flatMap((g) => g.ids);
                        if (e.target.checked) {
                          setSelectedPurchaseIds((prev) => Array.from(new Set([...prev, ...pageIds])));
                        } else {
                          const idSet = new Set(pageIds);
                          setSelectedPurchaseIds((prev) => prev.filter((id) => !idSet.has(id)));
                        }
                      }}
                      className="rounded border-border text-brand focus:ring-brand"
                    />
                  </Th>
                  <Th rowSpan={2} className="w-12 min-w-[48px] text-center">#</Th>
                  <Th rowSpan={2} className="min-w-[110px]">Purchase No.</Th>
                  <Th rowSpan={2} className="min-w-[170px]">Date & Time</Th>
                  <Th rowSpan={2} className="min-w-[120px]">Supplier</Th>
                  <Th rowSpan={2} className="min-w-[120px]">Item Code</Th>
                  <Th rowSpan={2} className="min-w-[210px]">Product</Th>
                  <Th rowSpan={2} className="min-w-[130px]">Category</Th>
                  <Th rowSpan={2} className="min-w-[120px]">In 1 Box</Th>
                  <Th colSpan={2} className="text-center border-b border-border/60">Quantity In</Th>
                  <Th colSpan={2} className="text-center border-b border-border/60">Buying Price</Th>
                  <Th colSpan={2} className="text-center border-b border-border/60">Goods Cost</Th>
                  <Th rowSpan={2} className="min-w-[140px] text-right">Shipping Cost</Th>
                  <Th rowSpan={2} className="min-w-[120px] text-right">Item Cost</Th>
                  <Th rowSpan={2} className="min-w-[130px] text-right">Shown Items Total</Th>
                  <Th rowSpan={2} className="min-w-[120px]">MFG Date</Th>
                  <Th rowSpan={2} className="min-w-[120px]">EXP Date</Th>
                  <Th rowSpan={2} className="min-w-[100px] text-center">Photo</Th>
                </Tr>
                <Tr>
                  <Th className="min-w-[80px] text-right font-medium text-[11px]">Box</Th>
                  <Th className="min-w-[80px] text-right font-medium text-[11px]">Piece</Th>
                  <Th className="min-w-[130px] text-right font-medium text-[11px]">Box</Th>
                  <Th className="min-w-[130px] text-right font-medium text-[11px]">Piece</Th>
                  <Th className="min-w-[130px] text-right font-medium text-[11px]">Box</Th>
                  <Th className="min-w-[130px] text-right font-medium text-[11px]">Piece</Th>
                </Tr>
              </Thead>
              <Tbody>
                {pagedDateGroupedPurchases.length === 0 ? (
                  <Tr>
                    <Td colSpan={21} className="py-12 text-center">
                      <div className="flex flex-col items-center justify-center gap-2 text-text-muted">
                        <div className="w-11 h-11 rounded-2xl bg-bg-subtle border border-border flex items-center justify-center">
                          <PackageIcon className="w-5 h-5" />
                        </div>
                        <p className="text-sm font-semibold text-text-primary">No Stock In records found</p>
                        <p className="text-xs text-text-muted">
                          {purchasesSearch || purchasesDateMode !== "ALL"
                            ? "Try clearing your search or date filter."
                            : "Create your first Stock In order to add inventory."}
                        </p>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={handleOpenCreatePurchase}
                          className="h-8 text-xs gap-1 mt-1 cursor-pointer"
                        >
                          <PlusIcon className="w-3.5 h-3.5" />
                          New Stock In
                        </Button>
                      </div>
                    </Td>
                  </Tr>
                ) : (
                  pagedDateGroupedPurchases.map((dateGroup, dateIdx) => (
                  <React.Fragment key={`pur-date-group-${dateGroup.date}`}>
                    {/* Date Section Header Row (Spacious & Soft Tint) */}
                    <Tr className={`${dateIdx > 0 ? "border-t-4 border-bg-base" : ""} bg-slate-100/90 dark:bg-slate-800/80 border-b border-border select-none`}>
                      <Td colSpan={21} className="py-3 px-3 text-xs font-bold text-text-primary">
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="flex items-center gap-2">
                            <span className="font-mono font-bold text-text-primary text-[13px]">{dateGroup.date}</span>
                            {dateGroup.date === getTodayDateStr() && (
                              <span className="text-[10px] px-2 py-0.5 rounded bg-brand/15 text-brand font-bold">Today</span>
                            )}
                          </span>
                          <span className="flex items-center gap-2 text-[11px] font-normal text-text-muted font-mono tabular-nums">
                            <span>
                              {dateGroup.orders.length} {dateGroup.orders.length === 1 ? "Order" : "Orders"} · {dateGroup.orders.reduce((sum, o) => sum + o.items.length, 0)} Items
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-brand/10 border border-brand/20 text-brand font-bold">
                              {formatMoneyKs(dateGroup.orders.reduce((sum, o) => sum + Number(o.totalCost || 0), 0))}
                            </span>
                          </span>
                        </div>
                      </Td>
                    </Tr>

                    {dateGroup.orders.map((group) => {
                      const isChecked = group.ids.every((id) => selectedPurchaseIdSet.has(id));
                      const isInspected = inspectedPurchaseId !== null && group.ids.includes(inspectedPurchaseId);
                      const pageOffsetIdx = pagedGroupedPurchases.indexOf(group);
                      const orderDisplayIdx = (purchasesPage - 1) * PAGE_SIZE + (pageOffsetIdx >= 0 ? pageOffsetIdx : 0) + 1;

                      return (
                        <React.Fragment key={group.orderKey}>
                          {/* Multi-product line rows: first row spans order info and cargo slip photo */}
                          {group.items.map((p, itemIdx) => {
                            const bpPiece = p.price_per_piece != null ? p.price_per_piece : (p.pieces_per_box > 0 ? p.price_per_box / p.pieces_per_box : 0);
                            return (
                              <Tr
                                key={p.id}
                                onClick={() =>
                                  setInspectedPurchaseId((prev) => (prev === p.id ? null : p.id))
                                }
                                className={`cursor-pointer transition-colors ${
                                  selectedPurchaseIdSet.has(p.id) || isInspected
                                    ? "bg-brand/[0.08] hover:bg-brand/[0.12]"
                                    : "hover:bg-bg-subtle/60"
                                }`}
                              >
                                {itemIdx === 0 && (
                                  <>
                                    <Td
                                      rowSpan={group.items.length}
                                      className="text-center align-middle bg-bg-base/80"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={(e) => {
                                          if (e.target.checked) {
                                            setSelectedPurchaseIds((prev) => Array.from(new Set([...prev, ...group.ids])));
                                          } else {
                                            const idSet = new Set(group.ids);
                                            setSelectedPurchaseIds((prev) => prev.filter((id) => !idSet.has(id)));
                                          }
                                        }}
                                        className="rounded border-border text-brand focus:ring-brand"
                                      />
                                    </Td>
                                    <Td
                                      rowSpan={group.items.length}
                                      className="text-center font-mono text-xs text-text-muted align-middle bg-bg-base/80"
                                    >
                                      {orderDisplayIdx}
                                    </Td>
                                    <Td
                                      rowSpan={group.items.length}
                                      className="font-mono font-bold text-xs text-text-primary align-middle bg-bg-base/80"
                                    >
                                      {group.purchaseNo}
                                    </Td>
                                    <Td
                                      rowSpan={group.items.length}
                                      className="font-mono text-xs text-text-primary whitespace-nowrap align-middle bg-bg-base/80"
                                    >
                                      {formatTimestamp(group.createdAt)}
                                    </Td>
                                    <Td
                                      rowSpan={group.items.length}
                                      className="text-xs text-text-primary align-middle bg-bg-base/80"
                                    >
                                      {group.supplierName}
                                    </Td>
                                  </>
                                )}
                                <Td className="font-mono font-bold text-xs text-text-primary">
                                  {p.stock_code || "-"}
                                </Td>
                                <Td className="text-xs text-text-primary">
                                  <div className="flex items-center gap-2">
                                    <GroceryPhotoThumbnail
                                      url={p.image_url}
                                      onClick={() => openProductPhotoModalByProductId(p.product_id, p.product_name)}
                                      title={`Product Photo: ${p.product_name}`}
                                    />
                                    <span className="font-medium">{p.product_name}</span>
                                  </div>
                                </Td>
                                <Td className="text-xs text-text-primary">{p.category_name || "General"}</Td>
                                <Td className="font-mono tabular-nums text-xs text-text-primary">
                                  {(() => {
                                    const pMode = resolveUnitMode(p.unit_mode, p.pieces_per_box);
                                    return pMode === "BOX"
                                      ? "Box Only"
                                      : pMode === "PIECE"
                                      ? "Pcs Only"
                                      : `${p.pieces_per_box} pcs in 1 box`;
                                  })()}
                                </Td>
                                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                  {p.boxes_qty}
                                </Td>
                                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                  {p.pieces_qty}
                                </Td>
                                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                  {formatMoneyKs(p.price_per_box || 0)}
                                </Td>
                                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                  {formatMoneyKs(bpPiece)}
                                </Td>
                                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                  {formatMoneyKs((p.boxes_qty || 0) * (p.price_per_box || 0))}
                                </Td>
                                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                  {formatMoneyKs((p.pieces_qty || 0) * bpPiece)}
                                </Td>
                                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                                  {formatMoneyKs(p.freight_total || 0)}
                                </Td>
                                <Td className="text-right font-mono tabular-nums text-xs text-text-primary font-semibold">
                                  {formatMoneyKs(p.total_landed_cost || 0)}
                                </Td>
                                {itemIdx === 0 && (
                                  <Td
                                    rowSpan={group.items.length}
                                    className="text-right font-mono font-bold tabular-nums text-xs text-brand align-middle bg-bg-base/80"
                                  >
                                    {formatMoneyKs(group.totalCost)}
                                  </Td>
                                )}
                                <Td className="font-mono text-xs text-text-primary">{p.manufacture_date || "-"}</Td>
                                <Td className="font-mono text-xs text-text-primary">{p.expire_date || "-"}</Td>
                                {itemIdx === 0 && (
                                  <Td
                                    rowSpan={group.items.length}
                                    className="text-center align-middle bg-bg-base/80"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <div className="flex justify-center">
                                      {p.purchase_image_url || (p.purchase_image_urls && p.purchase_image_urls.length > 0) ? (
                                        <GroceryPhotoThumbnail
                                          url={p.purchase_image_url || p.purchase_image_urls?.[0]}
                                          onClick={() => openPurchasePhotoModal(p)}
                                          title={`Cargo Slip / Receipt: ${group.purchaseNo}`}
                                        />
                                      ) : (
                                        <span className="text-text-muted text-[11px]">—</span>
                                      )}
                                    </div>
                                  </Td>
                                )}
                              </Tr>
                            );
                          })}
                        </React.Fragment>
                      );
                    })}
                  </React.Fragment>
                ))
                )}

              {/* Excel Spreadsheet Totals Footer Row (21 columns) */}
              <Tr className="bg-bg-subtle border-t-2 border-border font-semibold">
                <Td colSpan={9} className="text-xs text-text-primary">
                  Total ({groupedPurchases.length} orders · {filteredPurchases.length} items)
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {purchasesTotals.boxes}
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {purchasesTotals.pieces}
                </Td>
                <Td colSpan={2} />
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {formatMoneyKs(purchasesTotals.boxGoodsCost)}
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {formatMoneyKs(purchasesTotals.pieceGoodsCost)}
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {formatMoneyKs(purchasesTotals.shippingCost)}
                </Td>
                <Td className="text-right font-mono tabular-nums text-xs text-text-primary">
                  {formatMoneyKs(purchasesTotals.totalCost)}
                </Td>
                <Td className="text-right font-mono font-bold tabular-nums text-xs text-text-primary">
                  {formatMoneyKs(purchasesTotals.totalCost)}
                </Td>
                <Td colSpan={3} />
              </Tr>
            </Tbody>
          </TableContainer>

          {/* Pagination */}
          <div className="pt-2">
            <Pagination
              page={purchasesPage}
              pageSize={PAGE_SIZE}
              totalItems={groupedPurchases.length}
              totalPages={Math.max(1, Math.ceil(groupedPurchases.length / PAGE_SIZE))}
              onPageChange={setPurchasesPage}
            />
          </div>
          </div>

          {/* Purchases Bottom Inspector Panel (Unified Overall Order Summary) */}
          {inspectedPurchaseId !== null && (() => {
            const state = purchaseInspector?.id === inspectedPurchaseId ? purchaseInspector : null;
            if (!state?.rows) return renderBottomInspectorShell("Stock In Order", "details", () => {}, () => setInspectedPurchaseId(null),
              <p role="status" className="p-3 text-sm text-text-muted">{state?.error ? `${state.error} Close and select the order again to retry.` : "Loading complete order…"}</p>);
            const inspectedGroup = groupPurchasesHistory(state.rows)[0];
            const inspectedPur = inspectedGroup?.items[0];
            if (!inspectedPur) return null;
            const items = inspectedGroup ? inspectedGroup.items : [inspectedPur];
            const purchaseNo = inspectedGroup?.purchaseNo || inspectedPur.purchase_order_no || `#PUR-${inspectedPur.id}`;
            const supplier = inspectedGroup?.supplierName || inspectedPur.supplier_name || "General Supplier";
            const createdAt = inspectedGroup?.createdAt || inspectedPur.created_at;
            const totalBoxes = inspectedGroup ? inspectedGroup.totalBoxes : (inspectedPur.boxes_qty || 0);
            const totalPieces = inspectedGroup ? inspectedGroup.totalPieces : (inspectedPur.pieces_qty || 0);
            const totalFreight = inspectedGroup ? inspectedGroup.totalFreight : (inspectedPur.freight_total || 0);
            const totalCost = inspectedGroup ? inspectedGroup.totalCost : (inspectedPur.total_landed_cost || 0);
            const allSlips = Array.from(
              new Set(
                items.flatMap((it) => [it.purchase_image_url, ...(it.purchase_image_urls || [])].filter((url): url is string => Boolean(url)))
              )
            );

            return renderBottomInspectorShell(
              "Stock In Order: " + purchaseNo,
              "details",
              () => {},
              () => setInspectedPurchaseId(null),
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
                    Order Actions
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => handleOpenEditPurchase(inspectedPur)}
                    className="h-8 px-3 text-xs gap-1.5 cursor-pointer"
                  >
                    <PencilIcon className="w-3.5 h-3.5" />
                    Edit Stock In
                  </Button>
                </div>
                {renderAwsPropertySection("Stock In Order Summary", [
                  { label: "Purchase No", value: <span className="font-mono font-bold text-text-primary">{purchaseNo}</span> },
                  { label: "Supplier", value: <span className="font-medium text-text-primary">{supplier}</span> },
                  { label: "Date & Time", value: <span className="font-mono text-xs">{formatTimestamp(createdAt)}</span> },
                  { label: "Total Items", value: <span className="font-mono">{items.length} items</span> },
                  {
                    label: "Total Quantity",
                    value: (
                      <span className="font-mono font-semibold text-text-primary">
                        {totalBoxes} Box + {totalPieces} Pc
                      </span>
                    ),
                  },
                  { label: "Shipping / Freight", value: <span className="font-mono">{formatMoneyKs(totalFreight)}</span> },
                  {
                    label: "Total Landed Cost",
                    value: <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">{formatMoneyKs(totalCost)}</span>,
                  },
                  {
                    label: "Cargo Slips / Receipts",
                    value: allSlips.length > 0 ? (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {allSlips.map((url, idx) => (
                          <GroceryPhotoThumbnail
                            key={idx}
                            url={url}
                            onClick={() => setLightboxImageUrl(url)}
                            title={`Cargo Slip / Receipt (${idx + 1})`}
                          />
                        ))}
                      </div>
                    ) : (
                      <span className="text-text-muted">None</span>
                    ),
                  },
                ])}

                {/* Items in this Order */}
                <div className="rounded-xl border border-border bg-bg-base overflow-hidden shadow-xs">
                  <div className="px-4 py-2 border-b border-border bg-bg-subtle/50 text-[11px] font-bold text-text-primary">
                    <span>Stock In Items ({items.length})</span>
                  </div>
                  <TableContainer className="border-0 shadow-none rounded-none">
                    <Thead className="bg-brand-subtle">
                      <Tr>
                        <Th className="w-10">#</Th>
                        <Th>Product</Th>
                        <Th>Code</Th>
                        <Th>Category</Th>
                        <Th className="text-right">Boxes</Th>
                        <Th className="text-right">Pieces</Th>
                        <Th className="text-right">Price/Box</Th>
                        <Th className="text-right">Price/Pc</Th>
                        <Th className="text-right">Shipping</Th>
                        <Th className="text-right">Total Landed</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {items.map((it, idx) => (
                        <Tr key={it.id}>
                          <Td className="text-center font-mono text-xs text-text-muted">{idx + 1}</Td>
                          <Td className="text-xs font-medium text-text-primary">
                            <div className="flex items-center gap-1.5">
                              <GroceryPhotoThumbnail
                                url={it.image_url}
                                onClick={() => openProductPhotoModalByProductId(it.product_id, it.product_name)}
                                title={`Product Photo: ${it.product_name}`}
                              />
                              <span>{it.product_name}</span>
                            </div>
                          </Td>
                          <Td className="font-mono text-xs">{it.stock_code || "-"}</Td>
                          <Td className="text-xs text-text-muted">{it.category_name || "General"}</Td>
                          <Td className="text-right font-mono tabular-nums text-xs">{it.boxes_qty}</Td>
                          <Td className="text-right font-mono tabular-nums text-xs">{it.pieces_qty}</Td>
                          <Td className="text-right font-mono tabular-nums text-xs">{formatMoneyKs(it.price_per_box || 0)}</Td>
                          <Td className="text-right font-mono tabular-nums text-xs">{formatMoneyKs(it.price_per_piece || 0)}</Td>
                          <Td className="text-right font-mono tabular-nums text-xs">{formatMoneyKs(it.freight_total || 0)}</Td>
                          <Td className="text-right font-mono tabular-nums text-xs font-bold text-brand">{formatMoneyKs(it.total_landed_cost || 0)}</Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </TableContainer>
                </div>
              </div>,
            );
          })()}
        </div>
      )}

      {/* 5. INVENTORY MOVEMENT SPREADSHEET TABLE VIEW (AWS-Style Split Inspector) */}
      {activeSubSection === "groceryMovements" && (
        <div className="flex-1 flex flex-col overflow-hidden w-full">
          <div className="flex-1 overflow-y-auto p-4 space-y-3 w-full">
            {/* Header & Controls */}
            <div className="space-y-3 border-b border-border/60 bg-bg-base pb-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-text-primary">Stock Changes</h2>
                  <span className="text-[11px] text-text-muted">
                    Click any row to inspect the source record
                  </span>
                </div>
              </div>

              {/* Movements Search & Filters Bar (2-Tier) */}
              <div className="space-y-2">
                {/* Tier 1: Wide Spacious Search Bar + Refresh */}
                <div className="flex items-center gap-2 text-xs">
                  <div className="relative min-w-0 flex-1">
                    <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted pointer-events-none" />
                    <input
                      type="text"
                      value={movementsSearch}
                      onChange={(e) => setMovementsSearch(e.target.value)}
                      placeholder="Search movements by product, code, or reference type..."
                      className="w-full rounded-xl border border-border bg-bg-subtle h-9 pl-9 pr-9 text-xs text-text-primary placeholder:text-text-muted focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/20 transition-colors"
                    />
                    {movementsSearch && (
                      <button
                        type="button"
                        onClick={() => setMovementsSearch("")}
                        aria-label="Clear movements search"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-base flex items-center justify-center cursor-pointer transition-colors"
                      >
                        <XIcon className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={loadAllData}
                    disabled={loading}
                    className="h-9 px-3 gap-1.5 text-xs font-medium shrink-0 cursor-pointer"
                  >
                    <RefreshIcon className="w-3.5 h-3.5" />
                    Refresh
                  </Button>
                </div>

                {/* Tier 2: Date Filters */}
                <div className="flex items-center gap-2 flex-wrap text-xs">
                  {/* Date Presets */}
                  <div className="flex items-center gap-1.5 overflow-x-auto">
                    {(["ALL", "TODAY", "SINGLE", "RANGE"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => {
                          setMovementsDateMode(mode);
                          if (mode === "SINGLE" && !movementsSingleDate) setMovementsSingleDate(getTodayDateStr());
                          if (mode === "RANGE") {
                            if (!movementsStartDate) setMovementsStartDate(getTodayDateStr());
                            if (!movementsEndDate) setMovementsEndDate(getTodayDateStr());
                          }
                        }}
                        className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          movementsDateMode === mode
                            ? "bg-brand text-white shadow-xs font-semibold"
                            : "bg-bg-subtle text-text-secondary border border-border/60 hover:bg-bg-raised hover:text-text-primary"
                        }`}
                      >
                        {mode === "ALL" ? "All" : mode === "TODAY" ? "Today" : mode === "SINGLE" ? "Single Date" : "Range"}
                      </button>
                    ))}
                  </div>

                  {/* Single Date Picker */}
                  {movementsDateMode === "SINGLE" && (
                    <input
                      type="date"
                      value={movementsSingleDate}
                      onChange={(e) => setMovementsSingleDate(e.target.value)}
                      className="rounded-xl border border-border bg-bg-subtle h-8 px-2.5 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                    />
                  )}

                  {/* Date Range Pickers */}
                  {movementsDateMode === "RANGE" && (
                    <div className="flex items-center gap-1.5 text-xs text-text-muted">
                      <input
                        type="date"
                        value={movementsStartDate}
                        onChange={(e) => setMovementsStartDate(e.target.value)}
                        className="rounded-xl border border-border bg-bg-subtle h-8 px-2 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                      />
                      <span>to</span>
                      <input
                        type="date"
                        value={movementsEndDate}
                        onChange={(e) => setMovementsEndDate(e.target.value)}
                        className="rounded-xl border border-border bg-bg-subtle h-8 px-2 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                      />
                    </div>
                  )}

                  {/* Reset Filters */}
                  {(movementsSearch || movementsDateMode !== "ALL") && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setMovementsSearch("");
                        setMovementsDateMode("ALL");
                      }}
                      className="h-8 text-xs text-text-muted hover:text-text-primary px-2.5 cursor-pointer"
                    >
                      Reset
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {/* Wholesale Excel-Style TableContainer (Transaction-Level Grouped, 5 Columns) */}
            <TableContainer
              className={`${
                inspectedMovementId !== null ? "max-h-[calc(100vh-500px)] min-h-[200px]" : "max-h-[calc(100vh-190px)]"
              } shadow-xs`}
            >
              <Thead className="sticky top-0 z-10 bg-brand-subtle">
                <Tr>
                  <Th className="w-12 min-w-[48px] text-center">#</Th>
                  <Th className="min-w-[160px]">Date & Time</Th>
                  <Th className="min-w-[150px]">Source / Ref No.</Th>
                  <Th className="min-w-[140px]">Reason / Action</Th>
                  <Th className="min-w-[160px] text-right">Total Stock Change</Th>
                </Tr>
              </Thead>
              <Tbody>
                {pagedDateGroupedMovements.length === 0 ? (
                  <Tr>
                    <Td colSpan={5} className="py-12 text-center">
                      <div className="flex flex-col items-center justify-center gap-2 text-text-muted">
                        <div className="w-11 h-11 rounded-2xl bg-bg-subtle border border-border flex items-center justify-center">
                          <PackageIcon className="w-5 h-5" />
                        </div>
                        <p className="text-sm font-semibold text-text-primary">No stock changes found</p>
                        <p className="text-xs text-text-muted">
                          {movementsSearch || movementsDateMode !== "ALL"
                            ? "Try clearing your search or date filter."
                            : "Stock movements will appear here after sales, stock-ins, or adjustments."}
                        </p>
                      </div>
                    </Td>
                  </Tr>
                ) : (
                pagedDateGroupedMovements.map((dateGroup, dateIdx) => (
                  <React.Fragment key={`mov-date-group-${dateGroup.date}`}>
                    {/* Date Section Header Row (Spacious & Soft Tint) */}
                    <Tr className={`${dateIdx > 0 ? "border-t-4 border-bg-base" : ""} bg-slate-100/90 dark:bg-slate-800/80 border-b border-border select-none`}>
                      <Td colSpan={5} className="py-3 px-3 text-xs font-bold text-text-primary">
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="flex items-center gap-2">
                            <span className="font-mono font-bold text-text-primary text-[13px]">{dateGroup.date}</span>
                            {dateGroup.date === getTodayDateStr() && (
                              <span className="text-[10px] px-2 py-0.5 rounded bg-brand/15 text-brand font-bold">Today</span>
                            )}
                          </span>
                          <span className="text-[11px] font-normal text-text-muted font-mono tabular-nums">
                            {dateGroup.transactions.length} {dateGroup.transactions.length === 1 ? "Transaction" : "Transactions"} · {dateGroup.transactions.reduce((sum, g) => sum + g.items.length, 0)} Items
                          </span>
                        </div>
                      </Td>
                    </Tr>

                    {dateGroup.transactions.map((g) => {
                      const isInspected = inspectedMovementId !== null && g.ids.includes(inspectedMovementId);
                      const sign = g.netQtyChange > 0 ? "+" : g.netQtyChange < 0 ? "-" : "";
                      const hasMixedSigns =
                        g.totalBoxesChange !== 0 &&
                        g.totalPiecesChange !== 0 &&
                        Math.sign(g.totalBoxesChange) !== Math.sign(g.totalPiecesChange);
                      const absBoxes = Math.abs(g.totalBoxesChange);
                      const absPieces = Math.abs(g.totalPiecesChange);
                      const pageOffsetIdx = pagedGroupedMovements.indexOf(g);

                      return (
                        <Tr
                          key={g.transactionKey}
                          onClick={() =>
                            setInspectedMovementId((prev) => (prev !== null && g.ids.includes(prev) ? null : g.ids[0]))
                          }
                          className={`cursor-pointer transition-colors ${
                            isInspected ? "bg-brand/[0.08] hover:bg-brand/[0.12]" : "hover:bg-bg-subtle/60"
                          }`}
                        >
                          <Td className="text-center font-mono text-xs text-text-muted">
                            {(movementsPage - 1) * PAGE_SIZE + (pageOffsetIdx >= 0 ? pageOffsetIdx : 0) + 1}
                          </Td>
                          <Td className="font-mono text-xs text-text-primary whitespace-nowrap">
                            {formatTimestamp(g.createdAt)}
                          </Td>
                          <Td className="font-mono text-xs font-bold text-text-primary">
                            {g.refNo}
                          </Td>
                          <Td className="text-xs">
                            {g.refType === "PURCHASE" ? (
                              <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 font-semibold text-[11px]">
                                + Stock In
                              </span>
                            ) : g.refType === "SALE" ? (
                              <span className="px-2 py-0.5 rounded-md bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/20 font-semibold text-[11px]">
                                - Sale Out
                              </span>
                            ) : g.refType === "SALE_VOID" ? (
                              <span className="px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 font-semibold text-[11px]">
                                + Sale Void
                              </span>
                            ) : g.refType === "PURCHASE_EDIT" ? (
                              <span className="px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20 font-semibold text-[11px]">
                                ~ Purchase Edit
                              </span>
                            ) : g.refType === "PURCHASE_CANCEL" ? (
                              <span className="px-2 py-0.5 rounded-md bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/20 font-semibold text-[11px]">
                                - Purchase Cancel
                              </span>
                            ) : g.refType === "ADJUSTMENT" ? (
                              <span className="px-2 py-0.5 rounded-md bg-purple-500/10 text-purple-700 dark:text-purple-300 border border-purple-500/20 font-semibold text-[11px]">
                                ± Stock Adjustment
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-md bg-bg-subtle text-text-secondary border border-border font-medium text-[11px]">
                                {g.refType}
                              </span>
                            )}
                          </Td>
                          <Td
                            className={`text-right font-mono tabular-nums text-xs font-semibold ${
                              g.netQtyChange > 0
                                ? "text-emerald-600 dark:text-emerald-400"
                                : g.netQtyChange < 0
                                ? "text-rose-600 dark:text-rose-400"
                                : "text-text-primary"
                            }`}
                          >
                            {hasMixedSigns
                              ? `${g.totalBoxesChange > 0 ? "+" : ""}${g.totalBoxesChange} Box ${g.totalPiecesChange > 0 ? "+" : ""}${g.totalPiecesChange} Pc`
                              : `${sign} ${absBoxes} Box + ${absPieces} Pc`}
                          </Td>
                        </Tr>
                      );
                    })}
                  </React.Fragment>
                ))
                )}
              </Tbody>
            </TableContainer>

            {/* Pagination */}
            <div className="pt-2">
              <Pagination
                page={movementsPage}
                pageSize={PAGE_SIZE}
                totalItems={groupedMovements.length}
                totalPages={Math.max(1, Math.ceil(groupedMovements.length / PAGE_SIZE))}
                onPageChange={setMovementsPage}
              />
            </div>
          </div>

          {/* Movements Bottom Inspector Panel (Unified Overall Transaction Summary) */}
          {inspectedMovementId !== null && (() => {
            const inspectedGroup = groupedMovements.find((g) => g.ids.includes(inspectedMovementId));
            const inspectedMov = inspectedGroup?.items[0] || movements.find((m) => m.id === inspectedMovementId);
            if (!inspectedMov) return null;
            const items = inspectedGroup ? inspectedGroup.items : [inspectedMov];
            const refNo = inspectedGroup?.refNo || getMovementRef(inspectedMov).refNo;
            const partner = inspectedGroup?.partner || getMovementRef(inspectedMov).relatedText;
            const createdAt = inspectedGroup?.createdAt || inspectedMov.created_at;
            const sign = (inspectedGroup?.netQtyChange || inspectedMov.qty_change) > 0 ? "+" : (inspectedGroup?.netQtyChange || inspectedMov.qty_change) < 0 ? "-" : "";
            const totalBoxes = inspectedGroup ? Math.abs(inspectedGroup.totalBoxesChange) : Math.abs(Math.trunc(inspectedMov.qty_change / (inspectedMov.units_per_box || 1)));
            const totalPieces = inspectedGroup ? Math.abs(inspectedGroup.totalPiecesChange) : Math.abs(inspectedMov.qty_change % (inspectedMov.units_per_box || 1));

            return renderBottomInspectorShell(
              "Stock Change: " + refNo,
              "details",
              () => {},
              () => setInspectedMovementId(null),
              <div className="space-y-3">
                {renderAwsPropertySection("Transaction Change Summary", [
                  { label: "Reference No", value: <span className="font-mono font-bold text-text-primary">{refNo}</span> },
                  { label: "Action / Type", value: <span className="font-semibold">{inspectedMov.ref_type}</span> },
                  { label: "Customer / Supplier", value: <span className="font-medium text-text-primary">{partner || "—"}</span> },
                  { label: "Date & Time", value: <span className="font-mono text-xs">{formatTimestamp(createdAt)}</span> },
                  { label: "Total Items Changed", value: <span className="font-mono">{items.length} items</span> },
                  {
                    label: "Net Stock Change",
                    value: (
                      <span
                        className={`font-mono font-bold ${
                          (inspectedGroup?.netQtyChange || inspectedMov.qty_change) > 0
                            ? "text-emerald-600 dark:text-emerald-400"
                            : (inspectedGroup?.netQtyChange || inspectedMov.qty_change) < 0
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-text-primary"
                        }`}
                      >
                        {sign} {totalBoxes} Box + {totalPieces} Pc
                      </span>
                    ),
                  },
                ])}

                {/* Items in this Transaction */}
                <div className="rounded-xl border border-border bg-bg-base overflow-hidden shadow-xs">
                  <div className="px-4 py-2 border-b border-border bg-bg-subtle/50 text-[11px] font-bold text-text-primary">
                    <span>Changed Products ({items.length})</span>
                  </div>
                  <TableContainer className="border-0 shadow-none rounded-none">
                    <Thead className="bg-brand-subtle">
                      <Tr>
                        <Th className="w-10">#</Th>
                        <Th>Product</Th>
                        <Th>Code</Th>
                        <Th className="text-right">Previous Stock</Th>
                        <Th className="text-right">Stock Change</Th>
                        <Th className="text-right">Current Stock</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {items.map((m, idx) => {
                        const uPerBox = m.units_per_box || 1;
                        const prevUnits = m.balance_after - m.qty_change;
                        return (
                          <Tr key={m.id}>
                            <Td className="text-center font-mono text-xs text-text-muted">{idx + 1}</Td>
                            <Td className="text-xs font-medium text-text-primary">
                              <div className="flex items-center gap-1.5">
                                <GroceryPhotoThumbnail
                                  url={m.image_url}
                                  onClick={() => openProductPhotoModalByProductId(m.product_id || 0, m.product_name)}
                                  title={`Product Photo: ${m.product_name}`}
                                />
                                <span>{m.product_name}</span>
                              </div>
                            </Td>
                            <Td className="font-mono text-xs">{m.stock_code || "-"}</Td>
                            <Td className="text-right font-mono text-xs">{formatCompoundUnits(prevUnits, uPerBox, false, m.unit_mode)}</Td>
                            <Td
                              className={`text-right font-mono text-xs font-semibold ${
                                m.qty_change > 0
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : m.qty_change < 0
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-text-primary"
                              }`}
                            >
                              {formatCompoundUnits(m.qty_change, uPerBox, true, m.unit_mode)}
                            </Td>
                            <Td className="text-right font-mono text-xs font-semibold text-text-primary">
                              {formatCompoundUnits(m.balance_after, uPerBox, false, m.unit_mode)}
                            </Td>
                          </Tr>
                        );
                      })}
                    </Tbody>
                  </TableContainer>
                </div>
              </div>,
            );
          })()}
        </div>
      )}

      {/* 6. GENERAL COST (COUNT & EXPENSES) VIEW */}
      {(activeSubSection === "groceryGeneralCost" ||
        activeSubSection === "groceryPaymentCount" ||
        activeSubSection === "groceryExpenses") && (
        <GroceryGeneralCostPage
          session={session}
          branchId={GROCERY_BRANCH_ID}
          paymentMethods={paymentMethods}
          initialDate={moneyTargetDate}
          sales={salesHistory}
          onPaymentMethodCreated={(created) => {
            setPaymentMethods((prev) => {
              const name = typeof created === "string" ? created : created.name;
              if (!name || prev.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
                return prev;
              }
              return [...prev, typeof created === "string" ? { id: Date.now(), name } : created];
            });
          }}
          onPaymentMethodDeleted={(methodName) => {
            const lower = methodName.trim().toLowerCase();
            setPaymentMethods((prev) => prev.filter((p) => (p.name || "").trim().toLowerCase() !== lower));
          }}
        />
      )}

      {/* 7. MANAGE OTHER (PAYMENT METHODS, CATEGORIES, SUPPLIERS, ARCHIVED) */}
      {activeSubSection === "groceryManageOther" && (
        <GroceryDesktopManageOther
          session={session}
          branchId={GROCERY_BRANCH_ID}
          categories={categories}
          suppliers={suppliers}
          paymentMethods={paymentMethods}
          products={products}
          onRefreshData={loadAllData}
        />
      )}
        </>
      )}

      {/* Completed Sale Receipt Modal (Thermal receipt matching mobile) */}
      {(completedReceiptData || recentCompletedOrder) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150">
          <div className="max-w-sm w-full bg-slate-100 dark:bg-slate-900 p-4 rounded-2xl shadow-2xl border border-border flex flex-col max-h-[92vh] space-y-3">
            <div className="flex-1 min-h-0 overflow-y-auto">
              {completedReceiptData ? (
                <ThermalReceiptSlip data={completedReceiptData} lang={lang} className="!max-w-full !m-0 shadow-none border-0" />
              ) : (
                <div className="bg-bg-base p-4 rounded-xl space-y-3">
                  <div className="text-center space-y-1">
                    <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto text-base font-bold">
                      ✓
                    </div>
                    <h3 className="text-base font-bold text-text-primary">Sale Completed</h3>
                    <p className="text-[11px] text-text-muted">
                      {recentCompletedOrder?.orderNo}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="flex gap-2 pt-1 shrink-0">
              <Button
                type="button"
                variant="secondary"
                className="flex-1 py-2 font-medium gap-1.5"
                onClick={() => {
                  if (completedReceiptData) {
                    triggerPrintReceipt({
                      orderId: completedReceiptData.saleNo,
                      date: `${completedReceiptData.orderDate} ${completedReceiptData.orderTime}`,
                      customer: completedReceiptData.customer || "Walk-in Customer",
                      cashier: session?.user.email || "Cashier",
                      paymentMethod: completedReceiptData.paymentMethod,
                      items:
                        recentCompletedOrder?.items?.length > 0
                          ? recentCompletedOrder.items
                          : completedReceiptData.items.map((i) => ({
                              product_name: i.name,
                              boxes_sold: i.boxes || 0,
                              pieces_sold: i.pieces || 0,
                              price_per_box: i.boxes ? i.total / i.boxes : 0,
                              price_per_piece: !i.boxes && i.pieces ? i.total / i.pieces : 0,
                            })),
                      total: completedReceiptData.total,
                      paid: completedReceiptData.cashReceived || completedReceiptData.total,
                      debt: completedReceiptData.debt || 0,
                    });
                  } else if (recentCompletedOrder) {
                    triggerPrintReceipt({
                      orderId: recentCompletedOrder.orderNo || formatGrocerySaleNo(nextSaleId),
                      date: recentCompletedOrder.time,
                      customer: recentCompletedOrder.customer,
                      cashier: session?.user.email || "Cashier",
                      paymentMethod: recentCompletedOrder.paymentMethod,
                      items: recentCompletedOrder.items.map((i: any) => ({
                        product_name: i.product_name,
                        boxes_sold: i.boxes_sold,
                        pieces_sold: i.pieces_sold,
                        price_per_box: i.price_per_box,
                        price_per_piece: i.price_per_piece,
                      })),
                      total: recentCompletedOrder.total,
                      paid: recentCompletedOrder.paid,
                      debt: recentCompletedOrder.debt,
                    });
                  }
                }}
              >
                <PrinterIcon className="w-3.5 h-3.5" />
                Print Receipt
              </Button>
              <Button
                variant="primary"
                className="flex-1 py-2 font-medium"
                onClick={() => {
                  setCompletedReceiptData(null);
                  setRecentCompletedOrder(null);
                }}
              >
                Next Sale
              </Button>
            </div>
          </div>
        </div>
      )}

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
            className="fixed top-4 right-4 z-10 w-10 h-10 rounded-full bg-white/20 hover:bg-white/35 text-white flex items-center justify-center text-base font-bold transition-colors cursor-pointer shadow-lg"
          >
            ✕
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



      {/* Add Custom Payment Method Modal */}
      {isAddPaymentModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150">
          <Card className="p-5 max-w-xs w-full bg-bg-base space-y-3 shadow-2xl border border-border rounded-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-text-primary">Add Payment Method</h3>
              <button
                type="button"
                onClick={() => setIsAddPaymentModalOpen(false)}
                className="text-xs text-text-muted hover:text-text-primary"
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleAddPaymentMethod} className="space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-text-muted mb-1">
                  Method Name:
                </label>
                <input
                  type="text"
                  placeholder="e.g. WavePay, CB Pay, Card"
                  value={newPaymentName}
                  onChange={(e) => setNewPaymentName(e.target.value)}
                  className="w-full h-8 px-2.5 rounded border border-border bg-bg-base text-xs focus:outline-none focus:ring-1 focus:ring-brand font-medium"
                  autoFocus
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setIsAddPaymentModalOpen(false)}
                  className="text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={!newPaymentName.trim() || addingPaymentMethod}
                  className="text-xs"
                >
                  {addingPaymentMethod ? "Saving..." : "Save Method"}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* Photo Viewer & Multi-Image Uploader Modal (Photo Storage) */}
      {activePhotoTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150"
          onClick={() => setActivePhotoTarget(null)}
        >
          <Card
            className="p-5 max-w-xl w-full bg-bg-base border border-border shadow-2xl rounded-2xl flex flex-col max-h-[90vh] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between pb-3 border-b border-border shrink-0">
              <div>
                <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
                  <CameraSvgIcon className="w-4 h-4 text-brand" />
                  {activePhotoTarget.title}
                </h3>
                {activePhotoTarget.subtitle && (
                  <p className="text-[11px] text-text-muted mt-0.5">
                    {activePhotoTarget.subtitle}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setActivePhotoTarget(null)}
                className="w-6 h-6 rounded-md hover:bg-bg-subtle flex items-center justify-center text-xs text-text-muted hover:text-text-primary"
              >
                ✕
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
              {activePhotoTarget.imageUrls && activePhotoTarget.imageUrls.length > 0 ? (
                <>
                  <div className="w-full h-full max-h-[420px] overflow-y-auto overscroll-contain flex justify-center p-1">
                    <img
                      src={resolveGroceryImageUrl(activePhotoTarget.imageUrls[photoPreviewIndex] || activePhotoTarget.coverUrl)}
                      alt="Preview"
                      onClick={() =>
                        setLightboxImageUrl(
                          activePhotoTarget.imageUrls[photoPreviewIndex] || activePhotoTarget.coverUrl || null
                        )
                      }
                      title="Click to expand"
                      className="w-full h-auto max-w-full my-auto rounded-lg object-contain cursor-zoom-in"
                    />
                  </div>

                  {/* Previous / Next Navigation Arrows */}
                  {activePhotoTarget.imageUrls.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPhotoPreviewIndex((prev) =>
                            prev > 0 ? prev - 1 : activePhotoTarget.imageUrls.length - 1,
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
                            prev < activePhotoTarget.imageUrls.length - 1 ? prev + 1 : 0,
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
                    {photoPreviewIndex + 1} / {activePhotoTarget.imageUrls.length}
                  </span>

                  {/* Action Bar (Set as Cover, Delete) */}
                  {activePhotoTarget.type !== "sale" && (
                    <div className="absolute top-2 right-2 flex items-center gap-1.5">
                      {activePhotoTarget.imageUrls[photoPreviewIndex] === activePhotoTarget.coverUrl ? (
                        <span className="px-2 py-0.5 rounded bg-amber-500 text-white text-[11px] font-semibold flex items-center gap-1 shadow-sm">
                          ★ Cover Photo
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={photoActionLoading}
                          onClick={() =>
                            handleSetCoverPhoto(activePhotoTarget.imageUrls[photoPreviewIndex])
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
                          handleDeletePhoto(activePhotoTarget.imageUrls[photoPreviewIndex])
                        }
                        className="px-2 py-0.5 rounded bg-rose-600/80 hover:bg-rose-600 text-white text-[11px] font-medium transition-colors shadow-sm"
                        title="Delete this photo"
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div
                  onClick={() => photoFileInputRef.current?.click()}
                  className="flex flex-col items-center justify-center p-6 text-center cursor-pointer hover:opacity-80 transition-opacity"
                >
                  <div className="w-12 h-12 rounded-full bg-brand/10 border border-brand/20 flex items-center justify-center text-brand mb-2">
                    <CameraSvgIcon className="w-6 h-6" />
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
                {activePhotoTarget.imageUrls &&
                  activePhotoTarget.imageUrls.map((url, idx) => (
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
                      {url === activePhotoTarget.coverUrl && (
                        <span className="absolute top-0.5 right-0.5 text-amber-500 text-[10px] drop-shadow">
                          ★
                        </span>
                      )}
                    </button>
                  ))}
              </div>

              {activePhotoTarget.type !== "sale" && (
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
                    className="h-8 text-xs gap-1.5"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    Add Photos
                  </Button>
                </div>
              )}
            </div>
          </Card>
        </div>
      )}



      {/* Sale Edit Modal */}
      {editingSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150">
          <Card className="p-5 max-w-sm w-full bg-bg-base space-y-4 shadow-2xl border border-border rounded-xl">
            <div className="flex items-center justify-between border-b border-border pb-2.5">
              <div>
                <h3 className="text-sm font-bold text-text-primary">
                  Edit Sale #{editingSale.id}
                </h3>
                <p className="text-[11px] text-text-muted">
                  {editingSale.product_name} ({editingSale.boxes_sold} Box + {editingSale.pieces_sold} Piece)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSale(null)}
                className="text-xs text-text-muted hover:text-text-primary"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveEditSale} className="space-y-3 text-xs">
              <div>
                <label className="block text-text-muted font-medium mb-1">Customer Name</label>
                <Input
                  type="text"
                  placeholder="Walk-in Customer"
                  value={editSaleCustomer}
                  onChange={(e) => setEditSaleCustomer(e.target.value)}
                />
              </div>

              <div>
                <label className="block text-text-muted font-medium mb-1">Payment Method</label>
                <select
                  value={editSalePaymentMethod}
                  onChange={(e) => setEditSalePaymentMethod(e.target.value)}
                  className="w-full h-8 px-2.5 rounded border border-border bg-bg-base text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-brand font-medium"
                >
                  {allSalesPaymentOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-text-muted font-medium mb-1">
                  Paid Amount (Total: {formatMoneyKs(editingSale.total_amount)})
                </label>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={editSalePaidStr}
                  onChange={(e) => setEditSalePaidStr(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>

              <div>
                <label className="block text-text-muted font-medium mb-1">Staff / Cashier</label>
                <Input
                  type="text"
                  value={editSaleStaff}
                  onChange={(e) => setEditSaleStaff(e.target.value)}
                  className="text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setEditingSale(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" disabled={submitting}>
                  {submitting ? "Updating..." : "Save Sale"}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* Sale Order Group Edit Modal */}
      {editingSaleOrderGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150">
          <Card className="p-6 max-w-lg w-full bg-bg-base space-y-4 shadow-2xl border border-border rounded-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div>
                <h3 className="text-base font-bold text-text-primary flex items-center gap-2">
                  <span>Edit Sale Order</span>
                  <span className="font-mono text-xs px-2 py-0.5 rounded bg-brand/10 text-brand">
                    {editingSaleOrderGroup.saleNo}
                  </span>
                </h3>
                <p className="text-xs text-text-muted mt-0.5">
                  {formatTimestamp(editingSaleOrderGroup.createdAt)} • {editingSaleOrderGroup.items.length} product(s)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSaleOrderGroup(null)}
                className="text-text-muted hover:text-text-primary p-1 rounded-lg"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveEditSaleOrderGroup} className="space-y-4 text-xs">
              <div>
                <label className="block text-text-muted font-medium mb-1">Customer Name</label>
                <Input
                  type="text"
                  value={editSaleGroupCustomer}
                  placeholder="Walk-in Customer"
                  onChange={(e) => setEditSaleGroupCustomer(e.target.value)}
                  className="text-xs h-8"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-text-muted font-medium mb-1">Payment Method</label>
                  <select
                    value={editSaleGroupPaymentMethod}
                    onChange={(e) => setEditSaleGroupPaymentMethod(e.target.value)}
                    className="w-full h-8 px-2.5 rounded border border-border bg-bg-base text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-brand font-medium"
                  >
                    {allSalesPaymentOptions.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-text-muted font-medium mb-1">Staff / Cashier</label>
                  <Input
                    type="text"
                    value={editSaleGroupStaff}
                    onChange={(e) => setEditSaleGroupStaff(e.target.value)}
                    className="text-xs h-8"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-text-muted font-medium">
                    Paid Amount (Total: <span className="font-mono font-bold text-brand">{formatMoneyKs(editingSaleOrderGroup.totalBill)}</span>)
                  </label>
                  <button
                    type="button"
                    onClick={() => setEditSaleGroupPaidStr(String(editingSaleOrderGroup.totalBill))}
                    className="text-[11px] text-brand hover:underline font-semibold"
                  >
                    Full Payment
                  </button>
                </div>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={editSaleGroupPaidStr}
                  onChange={(e) => setEditSaleGroupPaidStr(e.target.value)}
                  className="font-mono text-xs h-8"
                />
              </div>

              {/* Order items preview & Load into Register button */}
              <div className="rounded-xl border border-border bg-bg-subtle/40 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-text-primary">Order Products</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-6 text-[11px] gap-1"
                    onClick={() => handleEditSaleInPosRegister(editingSaleOrderGroup)}
                  >
                    Load into POS Cart ↗
                  </Button>
                </div>
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                  {editingSaleOrderGroup.items.map((it: SaleHistoryItem) => (
                    <div key={it.id} className="flex items-center justify-between text-xs py-1 px-2 rounded bg-bg-base border border-border/60">
                      <div className="min-w-0 pr-2">
                        <div className="font-medium text-text-primary truncate">{it.product_name}</div>
                        <div className="text-[10px] text-text-muted">
                          {it.boxes_sold} boxes • {it.pieces_sold} pcs
                        </div>
                      </div>
                      <div className="font-mono font-semibold text-text-primary shrink-0">
                        {formatMoneyKs(it.total_amount)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setEditingSaleOrderGroup(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" disabled={submitting}>
                  {submitting ? "Saving..." : "Save Changes"}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* On-Screen Receipt Preview Modal */}
      {receiptPreviewData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150">
          <div className="max-w-sm w-full bg-slate-100 dark:bg-slate-900 p-4 rounded-2xl shadow-2xl border border-border flex flex-col max-h-[92vh] overflow-y-auto space-y-3">
            <div className="flex items-center justify-between border-b border-border/80 pb-2.5">
              <div className="flex items-center gap-2">
                <PrinterIcon className="w-4 h-4 text-brand" />
                <h3 className="text-sm font-bold text-text-primary">Receipt Preview</h3>
                <span className="font-mono text-xs px-2 py-0.5 rounded bg-brand/10 text-brand font-semibold">
                  {receiptPreviewData.saleNo}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setReceiptPreviewData(null);
                  setPrintingReceiptData(null);
                }}
                className="text-text-muted hover:text-text-primary p-1 rounded-lg text-xs"
              >
                ✕
              </button>
            </div>

            <ThermalReceiptSlip data={receiptPreviewData} lang={lang} className="!max-w-full !m-0 shadow-none border-0" />

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setReceiptPreviewData(null);
                  setPrintingReceiptData(null);
                }}
              >
                Close
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                className="gap-1.5"
                onClick={() => {
                  window.print();
                }}
              >
                <PrinterIcon className="w-3.5 h-3.5" />
                Print Receipt
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Add Category Modal */}
      {isAddCategoryModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150">
          <Card className="p-5 max-w-xs w-full bg-bg-base space-y-3 shadow-2xl border border-border rounded-xl">
            <div className="flex items-center justify-between border-b border-border pb-2">
              <h3 className="text-sm font-bold text-text-primary">Add New Category</h3>
              <button
                type="button"
                onClick={() => {
                  setIsAddCategoryModalOpen(false);
                  setNewCategoryName("");
                }}
                className="text-xs text-text-muted hover:text-text-primary"
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleAddCategory} className="space-y-3 text-xs">
              <div>
                <label className="block text-[11px] font-medium text-text-muted mb-1">
                  Category Name *
                </label>
                <Input
                  type="text"
                  placeholder="e.g. Beverages, Snacks, Dairy"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1 border-t border-border">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setIsAddCategoryModalOpen(false);
                    setNewCategoryName("");
                  }}
                  className="text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={submitting || !newCategoryName.trim()}
                  className="text-xs"
                >
                  {submitting ? "Saving..." : "Save Category"}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* Product Batches Breakdown Modal (Multi-Batch Expiry Traceability) */}

      {/* High-Security Deletion Confirmation Modal */}
      {safetyDeleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150">
          <Card className="p-5 max-w-md w-full bg-bg-base space-y-4 shadow-2xl border border-rose-500/30 rounded-xl">
            <div className="flex items-center justify-between border-b border-border pb-2.5">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-rose-500/10 text-rose-600 flex items-center justify-center font-bold">
                  <WarningIcon className="w-4 h-4 text-rose-600" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-text-primary">
                    Confirm Deletion ({safetyDeleteModal.type})
                  </h3>
                  <p className="text-[11px] text-rose-600 font-semibold">
                    {safetyDeleteModal.itemsSummary}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSafetyDeleteModal(null);
                  setSafetyDeleteInput("");
                }}
                className="text-xs text-text-muted hover:text-text-primary"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-700 space-y-1">
                <p className="font-semibold text-rose-800">
                  Are you sure you want to delete {safetyDeleteModal.ids.length} item(s)?
                </p>
                {safetyDeleteModal.impactDescription && (
                  <p className="text-[11px] text-rose-700 leading-relaxed">
                    {safetyDeleteModal.impactDescription}
                  </p>
                )}
              </div>

              {safetyDeleteModal.warningMessage && (
                <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-800 text-[11px] leading-relaxed">
                  <strong>Notice:</strong> {safetyDeleteModal.warningMessage}
                </div>
              )}

              {safetyDeleteModal.type !== "products" && (
                <div>
                  <label className="block font-semibold mb-1" htmlFor="void-reason">Reason for deleting</label>
                  <Input id="void-reason" value={voidReason} maxLength={255} onChange={(e) => setVoidReason(e.target.value)} />
                </div>
              )}

              <div>
                <label className="block text-[11px] font-medium text-text-secondary mb-1">
                  Type <span className="font-mono font-bold text-rose-600">DELETE</span> to confirm:
                </label>
                <Input
                  type="text"
                  placeholder="Type DELETE"
                  value={safetyDeleteInput}
                  onChange={(e) => setSafetyDeleteInput(e.target.value)}
                  className="font-mono text-xs border-rose-300 focus:border-rose-500 focus:ring-rose-500/20"
                  autoFocus
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSafetyDeleteModal(null);
                  setSafetyDeleteInput("");
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={safetyDeleteInput.trim().toUpperCase() !== "DELETE" || submitting || (safetyDeleteModal.type !== "products" && !voidReason.trim())}
                onClick={handleConfirmSafetyDelete}
                className="bg-rose-600 hover:bg-rose-700 text-white font-medium"
              >
                {submitting ? "Deleting..." : "Confirm Deletion"}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* POS Thermal Printable Receipt Slip (Targeted by @media print) */}
      {printingReceiptData && (
        <div id="grocery-thermal-receipt" className="hidden print:block text-black bg-white p-2">
          <style
            dangerouslySetInnerHTML={{
              __html: `
                @media print {
                  @page {
                    size: 80mm auto;
                    margin: 0;
                  }
                  body * {
                    visibility: hidden !important;
                  }
                  #grocery-thermal-receipt, #grocery-thermal-receipt * {
                    visibility: visible !important;
                  }
                  #grocery-thermal-receipt {
                    position: fixed !important;
                    left: 0 !important;
                    top: 0 !important;
                    width: 78mm !important;
                    max-width: 78mm !important;
                    padding: 4mm !important;
                    background: white !important;
                    color: black !important;
                    font-family: monospace !important;
                    font-size: 11px !important;
                    line-height: 1.3 !important;
                    display: block !important;
                    z-index: 999999 !important;
                  }
                }
              `,
            }}
          />
          <div className="text-center pb-2 border-b border-black">
            <h2 className="text-sm font-bold tracking-wider">DEMO GROCERY STORE</h2>
            <p className="text-[10px]">Supermarket & Wholesale System</p>
            <p className="text-[9px] text-gray-700 mt-1">
              {String(printingReceiptData.orderId).startsWith("S")
                ? `Sale No. ${printingReceiptData.orderId}`
                : `Order #${printingReceiptData.orderId}`}
            </p>
          </div>

          <div className="py-2 border-b border-black text-[10px] space-y-0.5">
            <div className="flex justify-between">
              <span>Date:</span>
              <span>{printingReceiptData.date}</span>
            </div>
            <div className="flex justify-between">
              <span>Customer:</span>
              <span>{printingReceiptData.customer}</span>
            </div>
            <div className="flex justify-between">
              <span>Cashier:</span>
              <span>{printingReceiptData.cashier}</span>
            </div>
            <div className="flex justify-between">
              <span>Payment:</span>
              <span>{printingReceiptData.paymentMethod}</span>
            </div>
          </div>

          <div className="py-2 border-b border-black">
            <div className="text-[10px] font-bold border-b border-dashed border-black pb-1 mb-1 flex justify-between">
              <span>ITEM</span>
              <span>QTY x PRICE</span>
              <span>TOTAL</span>
            </div>
            {printingReceiptData.items.map((item, idx) => {
              const itemTotal =
                item.boxes_sold * item.price_per_box + item.pieces_sold * item.price_per_piece;
              const qtyStr =
                item.boxes_sold > 0 && item.pieces_sold > 0
                  ? `${item.boxes_sold}B + ${item.pieces_sold}P`
                  : item.boxes_sold > 0
                  ? `${item.boxes_sold} Box`
                  : `${item.pieces_sold} Pcs`;
              return (
                <div key={idx} className="text-[10px] py-0.5">
                  <div className="font-semibold line-clamp-1">{item.product_name}</div>
                  <div className="flex justify-between text-gray-700 text-[9px]">
                    <span>{qtyStr}</span>
                    <span className="font-mono text-black text-[10px]">
                      {formatMoneyKs(itemTotal)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="py-2 border-b border-black text-[11px] font-mono space-y-1">
            <div className="flex justify-between font-bold text-xs">
              <span>GRAND TOTAL:</span>
              <span>{formatMoneyKs(printingReceiptData.total)}</span>
            </div>
            <div className="flex justify-between">
              <span>PAID:</span>
              <span>{formatMoneyKs(printingReceiptData.paid)}</span>
            </div>
            {printingReceiptData.debt > 0 && (
              <div className="flex justify-between font-bold text-red-600">
                <span>DEBT DUE:</span>
                <span>{formatMoneyKs(printingReceiptData.debt)}</span>
              </div>
            )}
          </div>

          <div className="text-center pt-3 text-[10px] space-y-0.5">
            <p className="font-semibold">Thank you for your purchase!</p>
            <p className="text-[9px] text-gray-600">Please retain receipt for exchange</p>
          </div>
        </div>
      )}
      {/* Archived Duplicate Name Restore Modal */}
      {archivedPromptProduct && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setArchivedPromptProduct(null)}
        >
          <Card
            className="w-full max-w-md p-6 border border-border rounded-xl space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-text-primary">Found in Deleted List</h3>
            <p className="text-sm text-text-secondary">
              Product <strong>"{archivedPromptProduct.name}"</strong> ({archivedPromptProduct.sku_code || "No SKU"}) is currently in the deleted list. Would you like to restore it?
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setArchivedPromptProduct(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={restoringArchived}
                onClick={async () => {
                  setRestoringArchived(true);
                  try {
                    const res = await fetch(
                      `${apiBaseUrl}/api/grocery/products/${archivedPromptProduct.id}/restore`,
                      {
                        method: "POST",
                        headers: session ? { Authorization: `Bearer ${session.access_token}` } : {},
                      }
                    );
                    if (!res.ok) {
                      const err = await res.json().catch(() => ({}));
                      throw new Error(extractGroceryErrorMessage(err, "Restore failed"));
                    }
                    invalidateGroceryOfflineCaches();
                    showToast("success", `Product "${archivedPromptProduct.name}" restored.`);
                    setArchivedPromptProduct(null);
                    setDataEntryView("none");
                    setEditingProduct(null);
                    loadAllData("inventory");
                  } catch (err: unknown) {
                    showToast("error", err instanceof Error ? err.message : "Restore failed");
                  } finally {
                    setRestoringArchived(false);
                  }
                }}
              >
                {restoringArchived ? "Restoring..." : "Restore Product"}
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

export default GroceryPosSystem;
