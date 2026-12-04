import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useToast } from "@renderer/lib/useToast";
import { useAppSettings } from "@renderer/lib/appSettings";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { Input } from "@renderer/components/ui/Input";
import { Select } from "@renderer/components/ui/Select";
import { TabBar } from "@renderer/components/ui/Tabs";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import {
  CheckIcon,
  ChevronLeftIcon,
  EyeIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
} from "@renderer/components/ui/icons";
import { ProductPhotoViewerModal } from "@renderer/components/features/wholesale/shared/ProductPhotoViewerModal";
import { getProductImageUrl } from "@renderer/components/features/wholesale/masterData/masterDataApi";
import {
  CUSTOMERS_URL,
  SUPPLIER_VOUCHERS_URL,
  vouchersFromWire,
  type SupplierVoucherWire,
  type WholesaleCustomerWire,
} from "@renderer/components/features/wholesale/shared/api";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesaleCustomers,
  invalidateWholesaleVouchers,
} from "@renderer/components/features/wholesale/shared/queryKeys";
import {
  colorQtyPairs,
  formatDate,
  formatKyat,
  todayIso,
} from "@renderer/components/features/wholesale/shared/shared";
import {
  formatSets,
  pricedAmount,
} from "@renderer/components/features/wholesale/shared/units";
import { ColorQuantityChips } from "@renderer/components/features/wholesale/shared/ColorQuantityChips";
import {
  colorPairsForText,
  serializeColorPairs,
  type StockRecord,
} from "@renderer/components/features/wholesale/inventory/stock";
import {
  canonicalStockCode,
  productOf,
  useProducts,
  useRecentPlaceRoles,
  useWarehousePlaces,
} from "@renderer/components/features/wholesale/masterData/masterData";
import { GROUP_LABELS } from "@renderer/components/features/wholesale/shared/products";
import { QuickEditProductModal } from "@renderer/components/features/wholesale/products/QuickEditProductModal";
import { StatusBadge } from "@renderer/components/features/wholesale/orders/OrderBadges";
import { type OrderStatus } from "@renderer/components/features/wholesale/orders/customerOrders";
import { PresetColorPicker } from "@renderer/components/features/wholesale/orders/PresetColorPicker";
import {
  deleteCustomerDelivery,
  deleteCustomerDeliveryBatch,
  listCustomerDeliveries,
  recordCustomerDispatch,
  recordCustomerPayment,
  updateCustomerDeliveryBatch,
  uploadDeliveryBatchPhoto,
  updateVoucherLineProductMeta,
  type DirectStockDeliveryBatchInput,
  type VoucherDelivery,
} from "@renderer/components/features/wholesale/vouchers/supplierVouchersApi";
import {
  discountAmount,
  type DiscountKind,
  type SupplierVoucher,
} from "@renderer/components/features/wholesale/vouchers/supplierVouchers";
import { PopupCell } from "@renderer/components/features/wholesale/receiving/PopupCell";
import { ProductCell } from "@renderer/components/features/wholesale/shared/ProductCell";
import { ProductLinePopup } from "@renderer/components/features/wholesale/shared/ProductLinePopup";
import { RateField } from "@renderer/components/features/wholesale/shared/RateField";
import {
  EDITABLE_COLUMN_HINT,
  EditMark,
} from "@renderer/components/features/wholesale/shared/ui";
import { formatBaht } from "@renderer/components/features/wholesale/shared/baht";
import {
  isForeignCurrency,
  previewKyatAmount,
} from "@renderer/components/features/wholesale/shared/currency";
import {
  buildCompanyStockPool,
  buildCustomerDateOrders,
  buildDeliveredColorsByVoucherLine,
  buildWarehouseStockByCode,
  buildWarehouseStockColorPool,
  computeCustomerOverview,
  customerDeliverableLines,
  matchReadyPairsByColor,
  remainingLineColorPairs,
} from "./customerDateOrders";
import { WholesaleApiError } from "../shared/apiClient";
import {
  buildDeliveryGroups,
  CustomerDeliveriesList,
  saleNoForGroup,
} from "./CustomerDeliveriesList";
import {
  MyanmarVoucherReceiptModal,
  type MyanmarReceiptData,
  type ReceiptLineItem,
} from "./MyanmarVoucherReceiptModal";

interface PendingDispatch {
  payload: DirectStockDeliveryBatchInput & { request_id: string };
  totalPairs: number;
  receiptData: MyanmarReceiptData;
  paidKyat: number;
}

function readPendingDispatch(key: string): PendingDispatch | null {
  try {
    const stored = sessionStorage.getItem(key);
    return stored ? (JSON.parse(stored) as PendingDispatch) : null;
  } catch {
    return null;
  }
}

interface SellingPriceDraft {
  selling_currency_code: "MMK" | "THB";
  selling_price: number;
  original_selling_price: number | null;
  selling_exchange_rate: number | null;
}

interface SpotSaleDraftRow {
  rowKey: string;
  stockCode: string;
  displayCode?: string;
  productGroups?: string[];
  location: string;
  selling_currency_code: "MMK" | "THB";
  selling_price: number;
  original_selling_price: number | null;
  selling_exchange_rate: number | null;
  colorBreakdown: string;
  movementId?: string;
  voucherLineId?: string | null;
  unit?: "pair" | "set" | "dozen";
  originalSnapshot?: {
    location: string;
    colorBreakdown: string;
    selling_price: number;
    selling_currency_code: "MMK" | "THB";
    original_selling_price: number | null;
    selling_exchange_rate: number | null;
  };
}

function findStockRecordForCode(
  stockRecords: StockRecord[],
  stockCode: string,
): StockRecord | undefined {
  const targetCode = canonicalStockCode(stockCode).toLowerCase();
  const rawCode = stockCode.trim().toLowerCase();
  return stockRecords.find((r) => {
    if (canonicalStockCode(r.stock_code).toLowerCase() === targetCode)
      return true;
    if (r.stock_code.trim().toLowerCase() === rawCode) return true;
    return (r.recognized_stock_codes ?? []).some(
      (c) =>
        c.trim().toLowerCase() === targetCode ||
        c.trim().toLowerCase() === rawCode,
    );
  });
}

function getWarehouseColorsForStockAtLocation(
  stockRecords: StockRecord[],
  stockCode: string,
  location: string,
): Record<string, number> {
  const rec = findStockRecordForCode(stockRecords, stockCode);
  if (!rec) return {};
  const targetLoc = location.trim().toLowerCase();
  const sum: Record<string, number> = {};
  for (const loc of rec.locations ?? []) {
    if (
      loc.is_warehouse === false ||
      loc.location.trim().toLowerCase() !== targetLoc
    ) {
      continue;
    }
    const whPairs = loc.warehouse_pairs ?? loc.on_hand_pairs ?? 0;
    if (whPairs <= 0) continue;
    const rawColors =
      loc.warehouse_colors !== undefined ? loc.warehouse_colors : loc.colors;
    const parsed = colorPairsForText(rawColors);
    for (const [c, q] of Object.entries(parsed)) {
      if (q > 0) sum[c] = (sum[c] ?? 0) + q;
    }
  }
  return sum;
}

function subtractColorBudgets(
  base: Record<string, number>,
  used: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [color, qty] of Object.entries(base)) {
    const rem = Math.max(0, qty - (used[color] ?? 0));
    if (rem > 0) out[color] = rem;
  }
  return out;
}

function minColorMaps(
  a: Record<string, number>,
  b: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [color, qtyA] of Object.entries(a)) {
    const m = Math.min(qtyA, b[color] ?? 0);
    if (m > 0) out[color] = m;
  }
  return out;
}

function SellingPriceDisplay({
  currency,
  originalPrice,
  exchangeRate,
  kyatPrice,
  todayRate,
}: {
  currency: "MMK" | "THB";
  originalPrice: number | null;
  exchangeRate: number | null;
  kyatPrice: number;
  todayRate: number;
}): React.JSX.Element {
  const isThb = isForeignCurrency(currency);
  const effectiveRate = exchangeRate && exchangeRate > 0 ? exchangeRate : todayRate;
  if (isThb) {
    const derivedKyat =
      originalPrice && originalPrice > 0 && effectiveRate > 0
        ? previewKyatAmount(originalPrice, effectiveRate)
        : kyatPrice;
    return (
      <div className="space-y-0.5 text-right">
        <div className="font-mono text-[13px] font-semibold text-text-primary">
          {originalPrice ? formatBaht(originalPrice) : "—"}
        </div>
        {derivedKyat > 0 && (
          <div className="font-mono text-[11px] text-text-muted">
            {formatKyat(derivedKyat)}
          </div>
        )}
      </div>
    );
  }
  if (!kyatPrice || kyatPrice <= 0) {
    return (
      <span className="inline-flex items-center rounded border border-dashed border-border/80 bg-bg-subtle/60 px-2 py-0.5 text-xs text-text-muted">
        Set price
      </span>
    );
  }
  return (
    <div className="font-mono text-[13px] font-semibold text-text-primary text-right">
      {formatKyat(kyatPrice)}
    </div>
  );
}

function groupLabelsFor(groups: readonly string[] | undefined): string[] {
  return (groups ?? [])
    .filter(Boolean)
    .map((group) => GROUP_LABELS[group as keyof typeof GROUP_LABELS] ?? group);
}

function addColorToBreakdown(
  currentText: string,
  color: string,
  fillPairs: number,
  unit: "pair" | "set" | "dozen",
  conversions?: { pair?: number; set?: number; dozen?: number },
): string {
  const existing = colorPairsForText(currentText, unit, conversions);
  const next: Record<string, number> = { ...existing };
  if (next[color] && next[color] > 0) {
    delete next[color];
  } else if (fillPairs > 0) {
    next[color] = fillPairs;
  }
  return serializeColorPairs(next, conversions?.set ?? 6);
}

const CHIP_SWATCHES: Record<string, string> = {
  black: "#111827",
  white: "#ffffff",
  red: "#ef4444",
  blue: "#3b82f6",
  navy: "#1e3a8a",
  pink: "#ec4899",
  grey: "#9ca3af",
  gray: "#9ca3af",
  brown: "#92400e",
  beige: "#d6c3a1",
  yellow: "#eab308",
  green: "#22c55e",
  purple: "#8b5cf6",
  orange: "#f97316",
};

function ClickableWarehouseChips({
  colorPairs,
  currentBreakdown,
  unit,
  conversions,
  onPick,
}: {
  colorPairs: Record<string, number>;
  currentBreakdown: string;
  unit: "pair" | "set" | "dozen";
  conversions?: { pair?: number; set?: number; dozen?: number };
  onPick: (nextBreakdown: string) => void;
}): React.JSX.Element {
  const entries = Object.entries(colorPairs).filter(([, q]) => q > 0);
  if (entries.length === 0) {
    return <span className="text-xs text-text-muted">None available</span>;
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 py-0.5">
      {entries.map(([color, pairs]) => (
        <button
          key={color}
          type="button"
          onClick={() =>
            onPick(
              addColorToBreakdown(
                currentBreakdown,
                color,
                pairs,
                unit,
                conversions,
              ),
            )
          }
          title={`Click to fill ${color}`}
          className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded border border-border/80 bg-bg-subtle/70 px-2 py-0.5 text-[11px] font-medium text-text-primary transition hover:border-brand hover:bg-brand-subtle/50"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full border border-border/80"
            style={{
              backgroundColor:
                CHIP_SWATCHES[color.toLowerCase()] ?? "#94a3b8",
            }}
          />
          <span className="capitalize">{color}</span>
          <span className="font-mono text-text-muted">
            {formatSets(pairs, conversions)}
          </span>
        </button>
      ))}
    </div>
  );
}

export function CustomerDeliverPage({
  session,
  customerName,
  orderDate = null,
  initialTab = "items",
  initialDeliveryBatchKey = null,
  onClose,
  onUnsavedChange,
  onOpenVoucher,
}: {
  session: Session;
  customerName: string;
  orderDate?: string | null;
  initialTab?: "items" | "deliveries";
  initialDeliveryBatchKey?: string | null;
  onClose: () => void;
  onUnsavedChange?: (dirty: boolean) => void;
  onOpenVoucher?: (voucherId: string) => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const showToast = useToast();
  const { settings } = useAppSettings(session);
  const todayRate = Number(settings?.today_exchange_rates?.THB) || 0;
  useProducts();
  const warehousePlaces = useWarehousePlaces();
  const recentPlaces = useRecentPlaceRoles();

  const [activeTab, setActiveTab] = useState<"items" | "deliveries">(initialTab);
  const [selectedHistoryKey, setSelectedHistoryKey] = useState<string | null>(
    initialDeliveryBatchKey,
  );
  const [includeOtherDates, setIncludeOtherDates] = useState(
    !Boolean(orderDate),
  );
  const [batchWarehouse, setBatchWarehouse] = useState("");
  const [deliveredOn, setDeliveredOn] = useState(todayIso());
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [note, setNote] = useState("");

  // Search bar state
  const [searchText, setSearchText] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const searchWrapperRef = useRef<HTMLDivElement | null>(null);

  // Selected customer line IDs in the selling table
  const [addedCustomerLineIds, setAddedCustomerLineIds] = useState<string[]>([]);
  const initializedCustomerRows = useRef(false);

  const [lineLocations, setLineLocations] = useState<Record<string, string>>({});
  const [breakdowns, setBreakdowns] = useState<Record<string, string>>({});
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [useUnassignedByLine, setUseUnassignedByLine] = useState<
    Record<string, boolean>
  >({});
  const [priceDrafts, setPriceDrafts] = useState<
    Record<string, SellingPriceDraft>
  >({});
  const [productMetaDrafts, setProductMetaDrafts] = useState<
    Record<
      string,
      {
        display_stock_code?: string;
        product_group?: string;
        inventory_groups?: string[];
      }
    >
  >({});

  // Warehouse free stock rows
  const [spotRows, setSpotRows] = useState<SpotSaleDraftRow[]>([]);

  // VoucherLinesTable-style Discount & Paid state
  const [discountKind, setDiscountKind] = useState<DiscountKind>("none");
  const [discountValue, setDiscountValue] = useState(0);
  const [discountRate, setDiscountRate] = useState<number | null>(
    todayRate > 0 ? todayRate : null,
  );

  const [paidKind, setPaidKind] = useState<"none" | "amount" | "baht">("none");
  const [paidValue, setPaidValue] = useState(0);
  const [paidRate, setPaidRate] = useState<number | null>(
    todayRate > 0 ? todayRate : null,
  );

  // Payment slip photos (same inline thumbnail grid as Voucher photos)
  const [savedPaymentPhotos, setSavedPaymentPhotos] = useState<string[]>([]);
  const [stagedPaymentPhotos, setStagedPaymentPhotos] = useState<
    Array<{ id: string; file: File; previewUrl: string }>
  >([]);
  const [photoViewerIndex, setPhotoViewerIndex] = useState<number | null>(null);
  const paymentPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const stagedPaymentPhotosRef = useRef(stagedPaymentPhotos);
  stagedPaymentPhotosRef.current = stagedPaymentPhotos;
  useEffect(() => {
    return () => {
      stagedPaymentPhotosRef.current.forEach((p) =>
        URL.revokeObjectURL(p.previewUrl),
      );
    };
  }, []);

  const [editProductCode, setEditProductCode] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<MyanmarReceiptData | null>(
    null,
  );
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [deleteSaleOpen, setDeleteSaleOpen] = useState(false);
  const loadedHistoryKey = useRef<string | null>(null);

  const dispatchInFlight = useRef(false);
  const pendingKey = `wholesale.sellDispatch:${session.user.id}:${customerName}:${orderDate ?? "all"}`;
  const pendingDispatch = useRef<PendingDispatch | null>(
    readPendingDispatch(pendingKey),
  );
  const [retryDispatch, setRetryDispatch] = useState<PendingDispatch | null>(
    () => pendingDispatch.current,
  );

  function rememberDispatch(next: PendingDispatch | null): void {
    pendingDispatch.current = next;
    setRetryDispatch(next);
    try {
      if (next) {
        sessionStorage.setItem(pendingKey, JSON.stringify(next));
      } else {
        sessionStorage.removeItem(pendingKey);
      }
    } catch {
      // Ignore storage failures.
    }
  }

  const initializedAddressFor = useRef<string | null>(null);

  const vouchersQuery = useQuery({
    queryKey: WHOLESALE_QUERY_KEYS.vouchers,
    queryFn: () =>
      fetchJson<SupplierVoucherWire[]>(
        `${SUPPLIER_VOUCHERS_URL}?page_size=2000`,
        session,
      ),
    select: vouchersFromWire,
  });

  const stockQuery = useQuery({
    queryKey: WHOLESALE_QUERY_KEYS.stock,
    queryFn: () =>
      fetchJson<StockRecord[]>(
        "/api/wholesale/inventory/stock?page_size=2000",
        session,
      ),
    staleTime: 0,
    refetchOnMount: "always",
  });

  const customersQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.customers, "including-inactive"],
    queryFn: () =>
      fetchJson<WholesaleCustomerWire[]>(
        `${CUSTOMERS_URL}?active_only=false&page_size=2000`,
        session,
      ),
  });

  const deliveriesQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.customerDeliveries, customerName],
    queryFn: () => listCustomerDeliveries(session, customerName),
    enabled: Boolean(customerName.trim()),
  });

  const allVouchers: SupplierVoucher[] = useMemo(
    () => vouchersQuery.data ?? [],
    [vouchersQuery.data],
  );
  const allStock: StockRecord[] = useMemo(
    () => stockQuery.data ?? [],
    [stockQuery.data],
  );
  const allCustomers = useMemo(
    () => customersQuery.data ?? [],
    [customersQuery.data],
  );
  const deliveries: VoucherDelivery[] = useMemo(
    () => deliveriesQuery.data ?? [],
    [deliveriesQuery.data],
  );
  const scopedDeliveries: VoucherDelivery[] = useMemo(() => {
    if (!orderDate || includeOtherDates) return deliveries;
    return deliveries.filter((d) => d.voucher_date === orderDate);
  }, [deliveries, orderDate, includeOtherDates]);

  useEffect(() => {
    const rec = allCustomers.find(
      (c) => c.name.trim().toLowerCase() === customerName.trim().toLowerCase(),
    );
    if (rec && initializedAddressFor.current !== rec.name) {
      initializedAddressFor.current = rec.name;
      setDeliveryAddress(rec.address ?? "");
    }
  }, [allCustomers, customerName]);

  // Close search dropdown on outside click
  useEffect(() => {
    function handleOutside(e: MouseEvent): void {
      if (
        searchWrapperRef.current &&
        !searchWrapperRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  const warehouseOptions = useMemo(() => {
    const seen = new Set(warehousePlaces.map((name) => name.trim().toLowerCase()));
    const set = new Set<string>();
    for (const wh of recentPlaces.warehouses) {
      if (seen.size === 0 || seen.has(wh.trim().toLowerCase())) {
        set.add(wh);
      }
    }
    for (const place of warehousePlaces) set.add(place);
    for (const rec of allStock) {
      for (const loc of rec.locations ?? []) {
        if (
          loc.is_warehouse !== false &&
          (loc.warehouse_pairs ?? loc.on_hand_pairs) > 0
        ) {
          set.add(loc.location);
        }
      }
    }
    return Array.from(set).filter(Boolean).sort();
  }, [recentPlaces.warehouses, warehousePlaces, allStock]);

  const warehouseStockByCode = useMemo(
    () => buildWarehouseStockByCode(allStock),
    [allStock],
  );
  const warehouseStockColorPool = useMemo(
    () => buildWarehouseStockColorPool(allStock),
    [allStock],
  );

  const deliveredColorsByLineId = useMemo(
    () => buildDeliveredColorsByVoucherLine(deliveries),
    [deliveries],
  );

  const companyStockPool = useMemo(
    () =>
      buildCompanyStockPool(
        allVouchers,
        warehouseStockByCode,
        warehouseStockColorPool,
        deliveredColorsByLineId,
      ),
    [
      allVouchers,
      warehouseStockByCode,
      warehouseStockColorPool,
      deliveredColorsByLineId,
    ],
  );

  const customerIdByNormName = useMemo(() => {
    const counts = new Map<string, number>();
    const ids = new Map<string, string>();
    for (const c of allCustomers) {
      const norm = (c.name || "").trim().toLowerCase();
      if (!norm) continue;
      counts.set(norm, (counts.get(norm) ?? 0) + 1);
      if (counts.get(norm) === 1) ids.set(norm, c.customer_id);
      else ids.delete(norm);
    }
    return ids;
  }, [allCustomers]);

  const customerOrders = useMemo(() => {
    const ordersMap = buildCustomerDateOrders(
      allVouchers,
      customerIdByNormName,
      warehouseStockByCode,
      warehouseStockColorPool,
      deliveredColorsByLineId,
    );
    const norm = customerName.trim().toLowerCase();
    const matchedId = customerIdByNormName.get(norm);
    const primaryKey = matchedId ? `id:${matchedId}` : `name:${norm}`;
    return ordersMap.get(primaryKey) ?? ordersMap.get(`name:${norm}`) ?? [];
  }, [
    allVouchers,
    customerIdByNormName,
    customerName,
    warehouseStockByCode,
    warehouseStockColorPool,
    deliveredColorsByLineId,
  ]);

  const customerOverview = useMemo(
    () =>
      computeCustomerOverview(
        customerOrders,
        warehouseStockByCode,
        warehouseStockColorPool,
        [],
        deliveries,
        deliveredColorsByLineId,
      ),
    [
      customerOrders,
      warehouseStockByCode,
      warehouseStockColorPool,
      deliveries,
      deliveredColorsByLineId,
    ],
  );

  const pendingLines = useMemo(() => {
    const targetDate = orderDate && !includeOtherDates ? orderDate : null;
    return customerDeliverableLines(allVouchers, customerName, targetDate);
  }, [allVouchers, customerName, orderDate, includeOtherDates]);

  const headerStatus = useMemo((): OrderStatus => {
    if (customerOrders.length === 0) return "ordered";
    if (customerOrders.every((o) => o.order_status === "fulfilled")) {
      return "delivered";
    }
    const anyDelivered = customerOrders.some(
      (o) =>
        o.order_status === "partly_delivered" ||
        o.order_status === "fulfilled",
    );
    if (anyDelivered) return "partly_delivered";
    if (
      customerOverview.totalNeedsPairs > 0 &&
      customerOverview.readyToDeliverPairs >= customerOverview.totalNeedsPairs
    ) {
      return "ready";
    }
    if (customerOverview.readyToDeliverPairs > 0) return "partly_ready";
    return "ordered";
  }, [customerOrders, customerOverview]);

  const companyStockProducts = useMemo(() => {
    const list: Array<{
      codeKey: string;
      stockCode: string;
      description: string;
      availPairs: number;
      colorPairs: Record<string, number>;
    }> = [];
    const seen = new Set<string>();
    for (const [codeKey, entry] of companyStockPool.entries()) {
      if (entry.totalPairs <= 0 || seen.has(codeKey)) continue;
      const whTotal = warehouseStockByCode.get(codeKey) ?? 0;
      if (whTotal <= 0) continue;
      seen.add(codeKey);
      const stockRec = allStock.find(
        (r) => canonicalStockCode(r.stock_code).toLowerCase() === codeKey,
      );
      list.push({
        codeKey,
        stockCode: stockRec?.stock_code || codeKey.toUpperCase(),
        description: stockRec?.description || "",
        availPairs: entry.totalPairs,
        colorPairs: entry.colorPairs,
      });
    }
    return list.sort((a, b) => a.stockCode.localeCompare(b.stockCode));
  }, [companyStockPool, warehouseStockByCode, allStock]);

  // Pre-populate ready customer rows once on initial load when opening from a specific date/customer
  useEffect(() => {
    if (initializedCustomerRows.current || pendingLines.length === 0) return;
    initializedCustomerRows.current = true;
    const readyIds = pendingLines
      .filter((e) => {
        const line = e.line;
        const remColors = remainingLineColorPairs(
          line,
          deliveredColorsByLineId.get(line.voucher_line_id),
        );
        const codeKey = canonicalStockCode(line.stock_code).toLowerCase();
        const whColors = warehouseStockColorPool.get(codeKey) ?? {};
        return matchReadyPairsByColor(remColors, whColors) > 0;
      })
      .map((e) => e.line.voucher_line_id);
    if (readyIds.length > 0) {
      setAddedCustomerLineIds(readyIds);
    }
  }, [pendingLines, deliveredColorsByLineId, warehouseStockColorPool]);

  const getRowLocation = useCallback(
    (lineId: string): string => lineLocations[lineId] ?? batchWarehouse ?? "",
    [lineLocations, batchWarehouse],
  );

  const enteredByWarehouseKey = useMemo(() => {
    const map = new Map<string, Record<string, number>>();
    for (const entry of pendingLines) {
      const lineId = entry.line.voucher_line_id;
      if (!addedCustomerLineIds.includes(lineId)) continue;
      const text = breakdowns[lineId] ?? "";
      if (!text.trim()) continue;
      const wh = getRowLocation(lineId).trim();
      if (!wh) continue;
      const key = `${canonicalStockCode(entry.line.stock_code).toLowerCase()}@@${wh.toLowerCase()}`;
      const parsed = colorPairsForText(
        text,
        entry.line.unit,
        entry.line.unit_conversions,
      );
      const bucket = map.get(key) ?? {};
      for (const [c, q] of Object.entries(parsed)) {
        if (q > 0) bucket[c] = (bucket[c] ?? 0) + q;
      }
      map.set(key, bucket);
    }
    for (const row of spotRows) {
      if (!row.stockCode || !row.colorBreakdown.trim()) continue;
      const wh = row.location.trim();
      if (!wh) continue;
      const key = `${canonicalStockCode(row.stockCode).toLowerCase()}@@${wh.toLowerCase()}`;
      const parsed = colorPairsForText(
        row.colorBreakdown,
        "set",
        productOf(row.stockCode)?.default_unit_conversions,
      );
      const bucket = map.get(key) ?? {};
      for (const [c, q] of Object.entries(parsed)) {
        if (q > 0) bucket[c] = (bucket[c] ?? 0) + q;
      }
      map.set(key, bucket);
    }
    return map;
  }, [pendingLines, addedCustomerLineIds, breakdowns, getRowLocation, spotRows]);

  function getPriceForLine(entryLine: {
    voucher_line_id: string;
    selling_currency_code?: string;
    selling_price?: number;
    original_selling_price?: number | null;
    selling_exchange_rate?: number | null;
  }): SellingPriceDraft {
    const draft = priceDrafts[entryLine.voucher_line_id];
    if (draft) return draft;
    return {
      selling_currency_code:
        entryLine.selling_currency_code === "THB" ? "THB" : "MMK",
      selling_price: entryLine.selling_price ?? 0,
      original_selling_price: entryLine.original_selling_price ?? null,
      selling_exchange_rate: entryLine.selling_exchange_rate ?? null,
    };
  }

  function handleApplyBatchWarehouse(wh: string): void {
    setBatchWarehouse(wh);
    setSpotRows((prev) => prev.map((r) => ({ ...r, location: r.location || wh })));
  }

  function handleAddCustomerLineFromSearch(lineId: string): void {
    setAddedCustomerLineIds((prev) =>
      prev.includes(lineId) ? prev : [...prev, lineId],
    );
    const entry = pendingLines.find((e) => e.line.voucher_line_id === lineId);
    const wh = getRowLocation(lineId).trim();
    if (entry && wh && !(breakdowns[lineId] ?? "").trim()) {
      const line = entry.line;
      const fullWhColors = getWarehouseColorsForStockAtLocation(
        allStock,
        line.stock_code,
        wh,
      );
      const remColors = remainingLineColorPairs(
        line,
        deliveredColorsByLineId.get(lineId),
      );
      const fillMap = minColorMaps(remColors, fullWhColors);
      const totalFill = Object.values(fillMap).reduce((s, q) => s + q, 0);
      if (totalFill > 0) {
        const setSize = line.unit_conversions?.set ?? 6;
        setBreakdowns((prev) => ({
          ...prev,
          [lineId]: serializeColorPairs(fillMap, setSize),
        }));
      }
    }
    setSearchText("");
    setDropdownOpen(false);
  }

  function handleAddSpotFromSearch(stockCode: string): void {
    const codeKey = canonicalStockCode(stockCode).toLowerCase();
    const catPrice = Number(productOf(stockCode)?.default_selling_price) || 0;
    const matchingPending = pendingLines.find(
      (e) =>
        canonicalStockCode(e.line.stock_code).toLowerCase() === codeKey &&
        (e.line.selling_price ?? 0) > 0,
    )?.line;
    const voucherFallback = !matchingPending
      ? allVouchers
          .flatMap((v) => v.lines ?? [])
          .find(
            (l) =>
              canonicalStockCode(l.stock_code).toLowerCase() === codeKey &&
              (l.selling_price ?? 0) > 0,
          )
      : undefined;
    const sourceLine = matchingPending ?? voucherFallback;
    const defaultPrice =
      catPrice > 0 ? catPrice : Number(sourceLine?.selling_price ?? 0);

    setSpotRows((prev) => [
      ...prev,
      {
        rowKey: `spot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        stockCode,
        location: batchWarehouse,
        selling_currency_code:
          sourceLine?.selling_currency_code === "THB" ? "THB" : "MMK",
        selling_price: defaultPrice,
        original_selling_price: sourceLine?.original_selling_price ?? null,
        selling_exchange_rate: sourceLine?.selling_exchange_rate ?? null,
        colorBreakdown: "",
      },
    ]);
    setSearchText("");
    setDropdownOpen(false);
  }

  function handleFillLine(lineId: string): void {
    const entry = pendingLines.find((e) => e.line.voucher_line_id === lineId);
    if (!entry) return;
    const line = entry.line;
    const wh = getRowLocation(lineId).trim();
    if (!wh) {
      showToast("info", "Select a warehouse first.");
      return;
    }
    const codeKey = canonicalStockCode(line.stock_code).toLowerCase();
    const whKey = `${codeKey}@@${wh.trim().toLowerCase()}`;
    const fullWhColors = getWarehouseColorsForStockAtLocation(
      allStock,
      line.stock_code,
      wh,
    );
    const totalUsed = enteredByWarehouseKey.get(whKey) ?? {};
    const selfParsed = colorPairsForText(
      breakdowns[lineId] ?? "",
      line.unit,
      line.unit_conversions,
    );
    const otherUsed: Record<string, number> = {};
    for (const [c, q] of Object.entries(totalUsed)) {
      const rem = Math.max(0, q - (selfParsed[c] ?? 0));
      if (rem > 0) otherUsed[c] = rem;
    }
    let availableHere = subtractColorBudgets(fullWhColors, otherUsed);
    if (useUnassignedByLine[lineId]) {
      const compEntry = companyStockPool.get(codeKey);
      availableHere = compEntry
        ? minColorMaps(availableHere, compEntry.colorPairs)
        : {};
    }
    const remColors = remainingLineColorPairs(
      line,
      deliveredColorsByLineId.get(lineId),
    );
    const fillMap = minColorMaps(remColors, availableHere);
    const totalFill = Object.values(fillMap).reduce((s, q) => s + q, 0);
    if (totalFill <= 0) {
      showToast(
        "info",
        `No matching colors currently available in ${wh} for ${line.display_stock_code || line.stock_code}.`,
      );
      return;
    }
    const setSize = line.unit_conversions?.set ?? 6;
    setBreakdowns((prev) => ({
      ...prev,
      [lineId]: serializeColorPairs(fillMap, setSize),
    }));
  }

  const activeCustomerEntries = useMemo(
    () =>
      addedCustomerLineIds
        .map((id) =>
          pendingLines.find((e) => e.line.voucher_line_id === id),
        )
        .filter((e): e is (typeof pendingLines)[number] => Boolean(e)),
    [addedCustomerLineIds, pendingLines],
  );

  const totalLiveCustomerNeedPairs = useMemo(() => {
    let total = 0;
    for (const e of pendingLines) {
      const line = e.line;
      const lineId = line.voucher_line_id;
      const baseRem = Math.max(
        0,
        line.quantity_pairs -
          (line.delivered_quantity_pairs ?? 0) -
          (line.lost_quantity_pairs ?? 0),
      );
      const entered =
        addedCustomerLineIds.includes(lineId) &&
        (breakdowns[lineId] ?? "").trim()
          ? colorQtyPairs(breakdowns[lineId], line.unit, line.unit_conversions)
          : 0;
      total += Math.max(0, baseRem - entered);
    }
    return total;
  }, [pendingLines, addedCustomerLineIds, breakdowns]);

  // Unified dropdown items: all available stock, sorted with customer needs first
  const unifiedDropdownItems = useMemo(() => {
    const byCode = new Map<
      string,
      {
        codeKey: string;
        stockCode: string;
        description: string;
        needPairs: number;
        availPairs: number;
        unaddedLineIds: string[];
        hasFreeStock: boolean;
      }
    >();

    // Track already entered pairs in the table per codeKey
    const enteredCustomerByCode = new Map<string, number>();
    for (const e of activeCustomerEntries) {
      const lineId = e.line.voucher_line_id;
      const text = (breakdowns[lineId] ?? "").trim();
      if (!text) continue;
      const pairs = colorQtyPairs(text, e.line.unit, e.line.unit_conversions);
      if (pairs > 0) {
        const ck = canonicalStockCode(e.line.stock_code).toLowerCase();
        enteredCustomerByCode.set(ck, (enteredCustomerByCode.get(ck) ?? 0) + pairs);
      }
    }

    const enteredSpotByCode = new Map<string, number>();
    for (const row of spotRows) {
      if (!row.stockCode || !row.colorBreakdown.trim()) continue;
      const ck = canonicalStockCode(row.stockCode).toLowerCase();
      const conversions = productOf(row.stockCode)?.default_unit_conversions;
      const pairs = colorQtyPairs(row.colorBreakdown, "set", conversions);
      if (pairs > 0) {
        enteredSpotByCode.set(ck, (enteredSpotByCode.get(ck) ?? 0) + pairs);
      }
    }

    // 1. Collect customer needs
    for (const e of pendingLines) {
      const line = e.line;
      const ck = canonicalStockCode(line.stock_code).toLowerCase();
      const rem = Math.max(
        0,
        line.quantity_pairs -
          (line.delivered_quantity_pairs ?? 0) -
          (line.lost_quantity_pairs ?? 0),
      );
      if (rem <= 0) continue;
      const existing = byCode.get(ck) ?? {
        codeKey: ck,
        stockCode: line.display_stock_code || line.stock_code,
        description:
          line.description || productOf(line.stock_code)?.description || "",
        needPairs: 0,
        availPairs: 0,
        unaddedLineIds: [],
        hasFreeStock: false,
      };
      existing.needPairs += rem;
      if (!addedCustomerLineIds.includes(line.voucher_line_id)) {
        existing.unaddedLineIds.push(line.voucher_line_id);
      }
      byCode.set(ck, existing);
    }

    // 2. Collect free warehouse stock
    for (const p of companyStockProducts) {
      const existing = byCode.get(p.codeKey) ?? {
        codeKey: p.codeKey,
        stockCode: p.stockCode,
        description: p.description || productOf(p.stockCode)?.description || "",
        needPairs: 0,
        availPairs: 0,
        unaddedLineIds: [],
        hasFreeStock: false,
      };
      existing.hasFreeStock = true;
      byCode.set(p.codeKey, existing);
    }

    // 3. Compute live available stock & live remaining customer need
    const q = searchText.trim().toLowerCase();
    const list: Array<{
      codeKey: string;
      stockCode: string;
      description: string;
      liveNeedPairs: number;
      liveAvailPairs: number;
      nextCustomerLineId: string | null;
      canAddSpot: boolean;
    }> = [];

    for (const item of byCode.values()) {
      const usedCust = enteredCustomerByCode.get(item.codeKey) ?? 0;
      const usedSpot = enteredSpotByCode.get(item.codeKey) ?? 0;
      const liveNeedPairs = Math.max(0, item.needPairs - usedCust);
      const totalWh = warehouseStockByCode.get(item.codeKey) ?? 0;
      const liveAvailPairs = Math.max(0, totalWh - usedCust - usedSpot);
      const nextCustomerLineId = item.unaddedLineIds[0] ?? null;
      const canAddSpot = item.hasFreeStock && liveAvailPairs > 0;

      if (liveNeedPairs <= 0 && liveAvailPairs <= 0) continue;
      if (!nextCustomerLineId && !canAddSpot) continue;
      if (
        q &&
        !item.stockCode.toLowerCase().includes(q) &&
        !item.description.toLowerCase().includes(q)
      ) {
        continue;
      }

      list.push({
        codeKey: item.codeKey,
        stockCode: item.stockCode,
        description: item.description,
        liveNeedPairs,
        liveAvailPairs,
        nextCustomerLineId,
        canAddSpot,
      });
    }

    // Sort: items customer needs first, then alphabetically by stock code
    return list.sort((a, b) => {
      const aNeeds = a.liveNeedPairs > 0 ? 0 : 1;
      const bNeeds = b.liveNeedPairs > 0 ? 0 : 1;
      if (aNeeds !== bNeeds) return aNeeds - bNeeds;
      return a.stockCode.localeCompare(b.stockCode);
    });
  }, [
    pendingLines,
    companyStockProducts,
    activeCustomerEntries,
    addedCustomerLineIds,
    breakdowns,
    spotRows,
    warehouseStockByCode,
    searchText,
  ]);

  const customerToSubmit = useMemo(() => {
    const list: Array<{
      voucher_line_id: string;
      stock_code: string;
      display_code: string;
      description: string;
      location: string;
      color_breakdown: string;
      unit: "pair" | "set" | "dozen";
      color_override: boolean;
      use_unassigned_stock: boolean;
      pairs: number;
      pricePerPair: number;
      amount: number;
      thbAmount: number;
    }> = [];
    for (const entry of activeCustomerEntries) {
      const line = entry.line;
      const lineId = line.voucher_line_id;
      const wh = getRowLocation(lineId).trim();
      const text = (breakdowns[lineId] ?? "").trim();
      if (!wh || !text) continue;
      const pairs = colorQtyPairs(text, line.unit, line.unit_conversions);
      if (pairs <= 0) continue;
      const draft = priceDrafts[lineId];
      const price = draft?.selling_price ?? line.selling_price ?? 0;
      const isThb =
        (draft?.selling_currency_code ?? line.selling_currency_code) === "THB";
      const origThb =
        draft?.original_selling_price ?? line.original_selling_price ?? 0;
      list.push({
        voucher_line_id: lineId,
        stock_code: line.stock_code,
        display_code: line.display_stock_code || line.stock_code,
        description: line.description || productOf(line.stock_code)?.description || "",
        location: wh,
        color_breakdown: text,
        unit: line.unit,
        color_override: Boolean(overrides[lineId]),
        use_unassigned_stock: Boolean(useUnassignedByLine[lineId]),
        pairs,
        pricePerPair: price,
        amount: pricedAmount(pairs, line.unit, price, line.unit_conversions),
        thbAmount:
          isThb && origThb > 0
            ? pricedAmount(pairs, line.unit, origThb, line.unit_conversions)
            : 0,
      });
    }
    return list;
  }, [
    activeCustomerEntries,
    getRowLocation,
    breakdowns,
    priceDrafts,
    overrides,
    useUnassignedByLine,
  ]);

  const spotToSubmit = useMemo(() => {
    const list: Array<{
      rowKey: string;
      stock_code: string;
      description: string;
      location: string;
      color_breakdown: string;
      pairs: number;
      selling_price: number;
      amount: number;
      thbAmount: number;
    }> = [];
    for (const row of spotRows) {
      if (!row.stockCode || !row.location.trim() || !row.colorBreakdown.trim())
        continue;
      const conversions = productOf(row.stockCode)?.default_unit_conversions;
      const rowUnit = row.unit ?? "set";
      const pairs = colorQtyPairs(row.colorBreakdown, rowUnit, conversions);
      if (pairs <= 0) continue;
      const isThb = row.selling_currency_code === "THB";
      const origThb = row.original_selling_price ?? 0;
      list.push({
        rowKey: row.rowKey,
        stock_code: row.stockCode,
        description: productOf(row.stockCode)?.description || "",
        location: row.location.trim(),
        color_breakdown: row.colorBreakdown.trim(),
        pairs,
        selling_price: row.selling_price,
        amount: pricedAmount(pairs, rowUnit, row.selling_price, conversions),
        thbAmount:
          isThb && origThb > 0
            ? pricedAmount(pairs, rowUnit, origThb, conversions)
            : 0,
      });
    }
    return list;
  }, [spotRows]);

  const customerGroupTotals = useMemo(() => {
    const pairs = customerToSubmit.reduce((s, r) => s + r.pairs, 0);
    const amount = customerToSubmit.reduce((s, r) => s + r.amount, 0);
    const thbAmount = customerToSubmit.reduce((s, r) => s + r.thbAmount, 0);
    return { pairs, amount, thbAmount };
  }, [customerToSubmit]);

  const spotGroupTotals = useMemo(() => {
    const pairs = spotToSubmit.reduce((s, r) => s + r.pairs, 0);
    const amount = spotToSubmit.reduce((s, r) => s + r.amount, 0);
    const thbAmount = spotToSubmit.reduce((s, r) => s + r.thbAmount, 0);
    return { pairs, amount, thbAmount };
  }, [spotToSubmit]);

  const totalEnteredPairs = customerGroupTotals.pairs + spotGroupTotals.pairs;
  const subtotalAmount = customerGroupTotals.amount + spotGroupTotals.amount;
  const subtotalThb = customerGroupTotals.thbAmount + spotGroupTotals.thbAmount;
  const hasThbItems = subtotalThb > 0;

  const discountKyat = useMemo(
    () =>
      discountAmount(
        discountKind,
        discountValue,
        subtotalAmount,
        discountRate ?? todayRate,
      ),
    [discountKind, discountValue, subtotalAmount, discountRate, todayRate],
  );

  const paidKyat = useMemo(() => {
    if (paidKind === "amount") return Math.max(0, paidValue);
    if (paidKind === "baht") {
      return previewKyatAmount(paidValue, paidRate ?? todayRate);
    }
    return 0;
  }, [paidKind, paidValue, paidRate, todayRate]);

  const netTotal = Math.max(0, subtotalAmount - discountKyat);
  const balanceDue = Math.max(0, netTotal - paidKyat);

  const discountThb = useMemo(() => {
    if (discountKind === "baht") return Math.max(0, discountValue);
    if (discountKind === "percent" && hasThbItems) {
      return Math.round((subtotalThb * discountValue) / 100);
    }
    const effRate = discountRate ?? todayRate;
    if (discountKind === "amount" && hasThbItems && effRate > 0) {
      return Math.round(discountKyat / effRate);
    }
    return 0;
  }, [
    discountKind,
    discountValue,
    discountKyat,
    discountRate,
    todayRate,
    hasThbItems,
    subtotalThb,
  ]);
  const netTotalThb = Math.max(0, subtotalThb - discountThb);
  const paidThb = useMemo(() => {
    if (paidKind === "baht") return Math.max(0, paidValue);
    const effRate = paidRate ?? todayRate;
    if (paidKind === "amount" && hasThbItems && effRate > 0) {
      return Math.round(paidKyat / effRate);
    }
    return 0;
  }, [paidKind, paidValue, paidKyat, paidRate, todayRate, hasThbItems]);
  const balanceThb = Math.max(0, netTotalThb - paidThb);

  function buildReceiptData(voucherNo: string): MyanmarReceiptData {
    const receiptItems: ReceiptLineItem[] = [
      ...customerToSubmit.map((r) => ({
        stockCode: r.display_code,
        description: r.description,
        colorText: r.color_breakdown,
        quantity: r.pairs,
        unitLabel: "Pairs",
        pricePerPair: r.pricePerPair,
        amount: r.amount,
      })),
      ...spotToSubmit.map((r) => ({
        stockCode: r.stock_code,
        description: r.description,
        colorText: r.color_breakdown,
        quantity: r.pairs,
        unitLabel: "Pairs",
        pricePerPair: r.selling_price,
        amount: r.amount,
      })),
    ];

    return {
      voucherNo,
      customerName,
      address: deliveryAddress.trim(),
      soldOn: deliveredOn,
      paymentMethod,
      items: receiptItems,
      subtotal: subtotalAmount,
      discount: discountKyat,
      netTotal,
      paid: paidKyat,
      balance: balanceDue,
    };
  }

  function handlePreviewReceipt(): void {
    if (totalEnteredPairs <= 0) return;
    const voucherNo = selectedHistoryGroup
      ? saleNoForGroup(selectedHistoryGroup)
      : "PREVIEW";
    setLastReceipt(buildReceiptData(voucherNo));
    setReceiptOpen(true);
  }

  async function handleConfirmSell(): Promise<void> {
    if (dispatchInFlight.current) return;
    if (!pendingDispatch.current) {
      const hasWarehouse =
        Boolean(batchWarehouse.trim()) ||
        (customerToSubmit.length + spotToSubmit.length > 0 &&
          customerToSubmit.every((r) => r.location.trim()) &&
          spotToSubmit.every((r) => r.location.trim()));
      if (!hasWarehouse) {
        showToast("error", "Please select a warehouse.");
        return;
      }
      if (!deliveryAddress.trim()) {
        showToast("error", "Please enter a delivery address.");
        return;
      }
      if (totalEnteredPairs <= 0) {
        showToast("error", "Enter at least one quantity to sell.");
        return;
      }

      const voucherNo = `S-${Date.now().toString().slice(-6)}`;
      const receiptData = buildReceiptData(voucherNo);

      rememberDispatch({
        totalPairs: totalEnteredPairs,
        receiptData,
        paidKyat,
        payload: {
          request_id: crypto.randomUUID(),
          location:
            customerToSubmit[0]?.location || spotToSubmit[0]?.location || "",
          delivered_on: deliveredOn,
          delivery_address: deliveryAddress.trim(),
          packages_count: 0,
          discount: discountKyat,
          paid: paidKyat,
          note: note.trim(),
          items: [
            ...customerToSubmit.map((row) => ({
              voucher_line_id: row.voucher_line_id,
              stock_code: row.stock_code,
              location: row.location,
              color_breakdown: row.color_breakdown,
              unit: row.unit,
              color_override: row.color_override,
              use_unassigned_stock: row.use_unassigned_stock,
              customer_name: customerName,
              ...priceDrafts[row.voucher_line_id],
            })),
            ...spotToSubmit.map((row) => {
              const price = spotRows.find((d) => d.rowKey === row.rowKey);
              return {
                customer_name: customerName,
                stock_code: row.stock_code,
                location: row.location,
                color_breakdown: row.color_breakdown,
                unit: "set" as const,
                selling_price: row.selling_price,
                selling_currency_code: price?.selling_currency_code,
                original_selling_price: price?.original_selling_price,
                selling_exchange_rate: price?.selling_exchange_rate,
              };
            }),
          ],
        },
      });
    }

    const dispatch = pendingDispatch.current;
    if (!dispatch) return;
    dispatchInFlight.current = true;
    setSaving(true);
    try {
      const createdMovements = await recordCustomerDispatch(session, dispatch.payload);
      const batchId = createdMovements[0]?.delivery_batch_id;
      const uploadedUrls: string[] = [];
      if (stagedPaymentPhotos.length > 0 && batchId) {
        const results = await Promise.all(
          stagedPaymentPhotos.map((item) =>
            uploadDeliveryBatchPhoto(session, batchId, item.file),
          ),
        );
        for (const res of results) {
          if (res.url && !uploadedUrls.includes(res.url)) {
            uploadedUrls.push(res.url);
          }
        }
      }
      if (dispatch.paidKyat > 0) {
        await recordCustomerPayment(session, {
          customer_name: customerName,
          paid_on: dispatch.payload.delivered_on,
          currency_code: "MMK",
          amount: dispatch.paidKyat,
          image_url: uploadedUrls[0] ?? null,
          image_urls: uploadedUrls.length > 0 ? uploadedUrls : undefined,
          note: `Sale ${dispatch.receiptData.voucherNo}`,
        });
      }
      stagedPaymentPhotos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      setStagedPaymentPhotos([]);
      const completedReceipt = dispatch.receiptData;
      rememberDispatch(null);

      void Promise.all([
        invalidateWholesaleVouchers(queryClient),
        invalidateWholesaleCustomers(queryClient),
        queryClient.invalidateQueries({ queryKey: WHOLESALE_QUERY_KEYS.stock }),
        queryClient.invalidateQueries({
          queryKey: WHOLESALE_QUERY_KEYS.customerDeliveries,
        }),
      ]);

      setBreakdowns({});
      setOverrides({});
      setUseUnassignedByLine({});
      setSpotRows([]);
      setAddedCustomerLineIds([]);
      setDiscountKind("none");
      setDiscountValue(0);
      setPaidKind("none");
      setPaidValue(0);
      setLastReceipt(completedReceipt);
      setReceiptOpen(true);

      showToast(
        "success",
        `Sold ${formatSets(dispatch.totalPairs)} to ${customerName}.`,
      );
    } catch (err) {
      if (
        err instanceof WholesaleApiError &&
        err.status &&
        err.status < 500 &&
        err.status !== 408
      ) {
        rememberDispatch(null);
      }
      showToast(
        "error",
        pendingDispatch.current
          ? "Sale status is unknown. Click Sell again to check."
          : err instanceof Error
            ? err.message
            : "Could not complete sale.",
      );
    } finally {
      dispatchInFlight.current = false;
      setSaving(false);
    }
  }

  const selectedHistoryGroup = useMemo(() => {
    if (!selectedHistoryKey) return null;
    return (
      buildDeliveryGroups(scopedDeliveries).find(
        (g) => g.key === selectedHistoryKey,
      ) ?? null
    );
  }, [selectedHistoryKey, scopedDeliveries]);

  useEffect(() => {
    if (!selectedHistoryGroup) {
      if (loadedHistoryKey.current !== null) {
        loadedHistoryKey.current = null;
      }
      return;
    }
    if (loadedHistoryKey.current === selectedHistoryGroup.key) return;
    loadedHistoryKey.current = selectedHistoryGroup.key;

    setBatchWarehouse(selectedHistoryGroup.warehouses[0] || "");
    setDeliveredOn(selectedHistoryGroup.deliveredOn || todayIso());
    setDeliveryAddress(selectedHistoryGroup.deliveryAddress || "");
    setNote(selectedHistoryGroup.note || "");
    setAddedCustomerLineIds([]);
    setBreakdowns({});
    const savedDiscount = selectedHistoryGroup.discount ?? 0;
    setDiscountKind(savedDiscount > 0 ? "amount" : "none");
    setDiscountValue(savedDiscount);
    const savedPaid = selectedHistoryGroup.paid ?? 0;
    setPaidKind(savedPaid > 0 ? "amount" : "none");
    setPaidValue(savedPaid);
    setSavedPaymentPhotos(selectedHistoryGroup.paymentPhotos ?? []);
    setSpotRows(
      selectedHistoryGroup.items.map((item) => ({
        rowKey: `hist-${item.movement_id}`,
        movementId: item.movement_id,
        voucherLineId: item.voucher_line_id ?? null,
        unit: item.unit ?? "set",
        stockCode: item.display_stock_code || item.stock_code,
        location: item.location || selectedHistoryGroup.warehouses[0] || "",
        selling_currency_code:
          item.selling_currency_code === "THB" ? "THB" : "MMK",
        selling_price: item.selling_price ?? 0,
        original_selling_price: item.original_selling_price ?? null,
        selling_exchange_rate: item.selling_exchange_rate ?? null,
        colorBreakdown: item.color_breakdown,
        originalSnapshot: {
          location: item.location || selectedHistoryGroup.warehouses[0] || "",
          colorBreakdown: item.color_breakdown,
          selling_price: item.selling_price ?? 0,
          selling_currency_code:
            item.selling_currency_code === "THB" ? "THB" : "MMK",
          original_selling_price: item.original_selling_price ?? null,
          selling_exchange_rate: item.selling_exchange_rate ?? null,
        },
      })),
    );
  }, [selectedHistoryGroup]);

  function resetSellForm(): void {
    setBreakdowns({});
    setOverrides({});
    setUseUnassignedByLine({});
    setSpotRows([]);
    setAddedCustomerLineIds([]);
    setDiscountKind("none");
    setDiscountValue(0);
    setPaidKind("none");
    setPaidValue(0);
    setNote("");
    setSavedPaymentPhotos([]);
    stagedPaymentPhotos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    setStagedPaymentPhotos([]);
  }

  function handleBackFromHistory(): void {
    if (
      initialDeliveryBatchKey &&
      selectedHistoryKey === initialDeliveryBatchKey
    ) {
      onUnsavedChange?.(false);
      onClose();
    } else {
      resetSellForm();
      setSelectedHistoryKey(null);
      setActiveTab("deliveries");
    }
  }

  async function handleSaveHistoryChanges(): Promise<void> {
    if (!selectedHistoryGroup) return;
    if (!batchWarehouse.trim() && spotRows.some((r) => !r.location.trim())) {
      showToast("error", "Please select a warehouse.");
      return;
    }
    if (!deliveryAddress.trim()) {
      showToast("error", "Please enter a delivery address.");
      return;
    }
    setSaving(true);
    try {
      const currentMovementIds = new Set(
        spotRows.map((r) => r.movementId).filter((id): id is string => Boolean(id)),
      );
      const removedIds = selectedHistoryGroup.items
        .map((i) => i.movement_id)
        .filter((id) => !currentMovementIds.has(id));

      const modifiedRows = spotRows.filter(
        (r) =>
          r.movementId &&
          r.originalSnapshot &&
          (r.location.trim() !== r.originalSnapshot.location.trim() ||
            r.colorBreakdown.trim() !== r.originalSnapshot.colorBreakdown.trim() ||
            r.selling_price !== r.originalSnapshot.selling_price ||
            r.selling_currency_code !== r.originalSnapshot.selling_currency_code ||
            r.original_selling_price !== r.originalSnapshot.original_selling_price ||
            r.selling_exchange_rate !== r.originalSnapshot.selling_exchange_rate),
      );
      const newSpotRows = spotRows.filter((r) => !r.movementId);

      // 1. Delete removed or modified movements first so stock is restored
      const idsToDelete = [
        ...removedIds,
        ...modifiedRows
          .map((r) => r.movementId)
          .filter((id): id is string => Boolean(id)),
      ];
      if (idsToDelete.length > 0) {
        await Promise.all(
          idsToDelete.map((id) => deleteCustomerDelivery(session, id)),
        );
      }

      // 2. Dispatch modified + newly added items
      const toDispatch = [
        ...customerToSubmit.map((row) => ({
          voucher_line_id: row.voucher_line_id,
          stock_code: row.stock_code,
          location: row.location,
          color_breakdown: row.color_breakdown,
          unit: row.unit,
          color_override: row.color_override,
          use_unassigned_stock: row.use_unassigned_stock,
          customer_name: customerName,
          ...priceDrafts[row.voucher_line_id],
        })),
        ...[...modifiedRows, ...newSpotRows]
          .filter((r) => r.colorBreakdown.trim() && r.location.trim())
          .map((r) => ({
            customer_name: customerName,
            voucher_line_id: r.voucherLineId ?? undefined,
            stock_code: r.stockCode,
            location: r.location.trim(),
            color_breakdown: r.colorBreakdown.trim(),
            unit: (r.unit ?? "set") as "pair" | "set" | "dozen",
            selling_price: r.selling_price,
            selling_currency_code: r.selling_currency_code,
            original_selling_price: r.original_selling_price,
            selling_exchange_rate: r.selling_exchange_rate,
          })),
      ];

      const modifiedIds = new Set(
        modifiedRows
          .map((r) => r.movementId)
          .filter((id): id is string => Boolean(id)),
      );
      const remainingInOrigBatch = spotRows.some(
        (r) => r.movementId && !modifiedIds.has(r.movementId),
      );

      let dispatchedBatchId: string | null = null;
      if (toDispatch.length > 0) {
        const dispatched = await recordCustomerDispatch(session, {
          request_id: crypto.randomUUID(),
          location: toDispatch[0].location || batchWarehouse || "",
          delivered_on: deliveredOn,
          delivery_address: deliveryAddress.trim(),
          packages_count: 0,
          discount: discountKyat,
          paid: paidKyat,
          payment_photos: savedPaymentPhotos,
          note: note.trim(),
          items: toDispatch,
        });
        dispatchedBatchId = dispatched[0]?.delivery_batch_id ?? null;
      }

      const targetBatchIds = Array.from(
        new Set(
          [
            remainingInOrigBatch ? selectedHistoryGroup.batchId : null,
            dispatchedBatchId,
          ].filter((id): id is string => Boolean(id)),
        ),
      );

      // 3. Upload newly staged payment photos directly to the active batch(es)
      const uploadedUrls: string[] = [];
      if (stagedPaymentPhotos.length > 0 && targetBatchIds.length > 0) {
        const results = await Promise.all(
          stagedPaymentPhotos.map((item) =>
            uploadDeliveryBatchPhoto(session, targetBatchIds[0], item.file),
          ),
        );
        for (const res of results) {
          if (res.url && !uploadedUrls.includes(res.url)) {
            uploadedUrls.push(res.url);
          }
        }
      }

      // 4. Update batch metadata + record additional payment in parallel
      const allPaymentPhotos = [...savedPaymentPhotos, ...uploadedUrls];
      const paidDelta = Math.max(0, paidKyat - (selectedHistoryGroup.paid ?? 0));
      await Promise.all([
        ...targetBatchIds.map((bid) =>
          updateCustomerDeliveryBatch(session, bid, {
            delivered_on: deliveredOn,
            delivery_address: deliveryAddress.trim(),
            packages_count: 0,
            discount: discountKyat,
            paid: paidKyat,
            payment_photos: allPaymentPhotos,
            note: note.trim(),
          }),
        ),
        ...(paidDelta > 0
          ? [
              recordCustomerPayment(session, {
                customer_name: customerName,
                paid_on: deliveredOn,
                currency_code: "MMK",
                amount: paidDelta,
                image_url: uploadedUrls[0] ?? null,
                image_urls: uploadedUrls.length > 0 ? uploadedUrls : undefined,
                note: `Sale update (${deliveredOn})`,
              }),
            ]
          : []),
      ]);

      void Promise.all([
        invalidateWholesaleVouchers(queryClient),
        invalidateWholesaleCustomers(queryClient),
        queryClient.invalidateQueries({ queryKey: WHOLESALE_QUERY_KEYS.stock }),
        queryClient.invalidateQueries({
          queryKey: WHOLESALE_QUERY_KEYS.customerDeliveries,
        }),
      ]);

      showToast("success", "Sale updated.");
      handleBackFromHistory();
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update sale.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDeleteHistorySale(): Promise<void> {
    if (!selectedHistoryGroup?.batchId) return;
    setSaving(true);
    try {
      await deleteCustomerDeliveryBatch(session, selectedHistoryGroup.batchId);
      await Promise.all([
        invalidateWholesaleVouchers(queryClient),
        invalidateWholesaleCustomers(queryClient),
        queryClient.invalidateQueries({ queryKey: WHOLESALE_QUERY_KEYS.stock }),
        queryClient.invalidateQueries({
          queryKey: WHOLESALE_QUERY_KEYS.customerDeliveries,
        }),
      ]);
      setDeleteSaleOpen(false);
      showToast("success", "Sale removed and warehouse stock restored.");
      handleBackFromHistory();
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not delete sale.",
      );
    } finally {
      setSaving(false);
    }
  }

  const isEditingHistory = Boolean(selectedHistoryGroup);

  const isHistoryDirty = useMemo(() => {
    if (!selectedHistoryGroup) return false;
    if (deliveredOn !== (selectedHistoryGroup.deliveredOn || "")) return true;
    if (deliveryAddress.trim() !== (selectedHistoryGroup.deliveryAddress || "").trim())
      return true;
    if (note.trim() !== (selectedHistoryGroup.note || "").trim()) return true;
    if (addedCustomerLineIds.length > 0) return true;
    if (
      discountKyat !== (selectedHistoryGroup.discount ?? 0) ||
      paidKyat !== (selectedHistoryGroup.paid ?? 0) ||
      savedPaymentPhotos.length !== (selectedHistoryGroup.paymentPhotos?.length ?? 0) ||
      savedPaymentPhotos.some((u, i) => u !== selectedHistoryGroup.paymentPhotos?.[i]) ||
      stagedPaymentPhotos.length > 0
    )
      return true;
    if (spotRows.length !== selectedHistoryGroup.items.length) return true;
    return spotRows.some(
      (r) =>
        !r.movementId ||
        !r.originalSnapshot ||
        r.location.trim() !== r.originalSnapshot.location.trim() ||
        r.colorBreakdown.trim() !== r.originalSnapshot.colorBreakdown.trim() ||
        r.selling_price !== r.originalSnapshot.selling_price ||
        r.selling_currency_code !== r.originalSnapshot.selling_currency_code ||
        r.original_selling_price !== r.originalSnapshot.original_selling_price ||
        r.selling_exchange_rate !== r.originalSnapshot.selling_exchange_rate,
    );
  }, [
    selectedHistoryGroup,
    deliveredOn,
    deliveryAddress,
    note,
    addedCustomerLineIds,
    discountKyat,
    paidKyat,
    stagedPaymentPhotos,
    spotRows,
  ]);

  const hasUnsaved = isEditingHistory
    ? isHistoryDirty
    : totalEnteredPairs > 0 ||
      spotRows.length > 0 ||
      Object.keys(breakdowns).length > 0;
  useEffect(() => {
    onUnsavedChange?.(hasUnsaved);
  }, [hasUnsaved, onUnsavedChange]);

  return (
    <div className="-mx-3.5 sm:-mx-4.5 -my-3 sm:-my-3.5 flex flex-1 flex-col bg-bg-subtle overflow-hidden text-text-primary">
      {/* Header */}
      <header className="shrink-0 border-b border-border bg-bg-base px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={isEditingHistory ? handleBackFromHistory : onClose}
              className="gap-1.5 text-text-secondary hover:text-text-primary"
            >
              <ChevronLeftIcon className="h-4 w-4" />
              Back
            </Button>
            <span className="h-4 w-px bg-border" />
            <div className="flex items-center gap-2.5 min-w-0">
              <h1 className="truncate text-lg font-bold text-text-primary">
                {isEditingHistory
                  ? `Sale · ${customerName}`
                  : `Sell · ${customerName}`}
              </h1>
              {isEditingHistory && selectedHistoryGroup ? (
                <>
                  <span className="rounded-full bg-bg-subtle px-2.5 py-0.5 font-mono text-xs font-semibold text-text-primary">
                    {saleNoForGroup(selectedHistoryGroup)}
                  </span>
                  <span className="rounded-full bg-bg-subtle px-2.5 py-0.5 text-xs font-medium text-text-secondary">
                    {formatDate(selectedHistoryGroup.deliveredOn)}
                  </span>
                </>
              ) : (
                <StatusBadge status={headerStatus} size="sm" />
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isEditingHistory &&
              (Boolean(orderDate) || pendingLines.length > 0) &&
              orderDate && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  aria-pressed={includeOtherDates}
                  onClick={() => setIncludeOtherDates((v) => !v)}
                  className={cn(
                    "text-xs",
                    includeOtherDates &&
                      "border-brand/50 bg-brand-subtle text-brand font-semibold",
                  )}
                >
                  {includeOtherDates
                    ? "Showing all dates"
                    : "Include other dates"}
                </Button>
              )}
            {(activeTab === "items" || isEditingHistory) &&
              totalEnteredPairs > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={handlePreviewReceipt}
                  className="text-xs"
                >
                  {isEditingHistory ? "Receipt" : "Preview Receipt"}
                </Button>
              )}
            {!isEditingHistory && lastReceipt && totalEnteredPairs === 0 && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setReceiptOpen(true)}
                className="text-xs"
              >
                View Receipt
              </Button>
            )}
            {isEditingHistory ? (
              <>
                {selectedHistoryGroup?.batchId && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={saving}
                    onClick={() => setDeleteSaleOpen(true)}
                    className="text-xs text-error hover:bg-error-subtle"
                  >
                    Delete sale
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  loading={saving}
                  disabled={saving || !isHistoryDirty}
                  onClick={() => void handleSaveHistoryChanges()}
                  className="gap-1.5 text-xs"
                >
                  <CheckIcon className="h-3.5 w-3.5" />
                  Save changes
                </Button>
              </>
            ) : (
              activeTab === "items" && (
                <>
                  {retryDispatch && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={saving}
                      onClick={() => rememberDispatch(null)}
                      className="text-xs"
                    >
                      Discard
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    loading={saving}
                    disabled={
                      saving || (totalEnteredPairs <= 0 && !retryDispatch)
                    }
                    title={
                      !saving && totalEnteredPairs <= 0 && !retryDispatch
                        ? "Select a warehouse and enter at least 1 item to sell."
                        : undefined
                    }
                    onClick={() => void handleConfirmSell()}
                    className="gap-1.5 text-xs"
                  >
                    <CheckIcon className="h-3.5 w-3.5" />
                    {retryDispatch
                      ? "Retry Sell"
                      : totalEnteredPairs > 0
                        ? `Sell (${formatSets(totalEnteredPairs)})`
                        : "Sell"}
                  </Button>
                </>
              )
            )}
          </div>
        </div>

        {!isEditingHistory && (
          <TabBar
            className="mt-3"
            tabs={[
              {
                id: "items",
                label: "Sell items",
                badge:
                  activeCustomerEntries.length + spotRows.length || undefined,
              },
              {
                id: "deliveries",
                label: "Sales history",
                badge: scopedDeliveries.length || undefined,
              },
            ]}
            activeTab={activeTab}
            onSelect={(tab) => setActiveTab(tab as "items" | "deliveries")}
          />
        )}
      </header>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {!isEditingHistory && activeTab === "deliveries" ? (
          <CustomerDeliveriesList
            session={session}
            deliveries={scopedDeliveries}
            initialExpandedKey={initialDeliveryBatchKey}
            emptyMessage={
              orderDate && !includeOtherDates
                ? `No sales recorded for ${formatDate(orderDate)}.`
                : "No sales recorded yet."
            }
            onOpenDeliveryBatch={(key) => setSelectedHistoryKey(key)}
            onOpenVoucher={(voucherId) => onOpenVoucher?.(voucherId)}
          />
        ) : (
          <>
            {/* Compact Top Inputs (3 core fields) + End-to-End Divider */}
            <div className="-mx-6 border-b border-border px-6 pb-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-text-muted">
                  Warehouse <span className="text-error">*</span>
                </label>
                <Select
                  value={batchWarehouse}
                  onChange={(e) => handleApplyBatchWarehouse(e.target.value)}
                >
                  <option value="">Select warehouse...</option>
                  {warehouseOptions.map((wh) => (
                    <option key={wh} value={wh}>
                      {wh}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-text-muted">
                  Sale date
                </label>
                <Input
                  type="date"
                  value={deliveredOn}
                  onChange={(e) => setDeliveredOn(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-text-muted">
                  Delivery address <span className="text-error">*</span>
                </label>
                <Input
                  placeholder="Enter delivery address"
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                />
              </div>
              </div>
            </div>

            {/* Long Search Bar + Clean Dropdown (Customer first, Warehouse Stock second) */}
            <div ref={searchWrapperRef} className="relative">
              <div className="relative flex items-center">
                <SearchIcon className="pointer-events-none absolute left-3.5 h-4 w-4 text-text-muted" />
                <input
                  type="text"
                  value={searchText}
                  onFocus={() => setDropdownOpen(true)}
                  onChange={(e) => {
                    setSearchText(e.target.value);
                    setDropdownOpen(true);
                  }}
                  placeholder="Search stock code or description to add product for selling"
                  className="w-full rounded-xl border border-border bg-bg-base py-2.5 pl-10 pr-48 text-sm text-text-primary placeholder:text-text-muted focus:border-brand focus:outline-none"
                />
                <span
                  className={cn(
                    "pointer-events-none absolute right-2.5 inline-flex items-center rounded-lg px-2.5 py-1 text-xs font-medium",
                    totalLiveCustomerNeedPairs > 0
                      ? "bg-brand-subtle text-brand"
                      : "bg-bg-subtle text-text-muted",
                  )}
                >
                  {totalLiveCustomerNeedPairs > 0
                    ? `Customer needs · ${formatSets(totalLiveCustomerNeedPairs)}`
                    : "No customer needs"}
                </span>
              </div>

              {dropdownOpen && (
                <div className="absolute left-0 right-0 z-30 mt-1.5 max-h-80 overflow-y-auto divide-y divide-border/50 rounded-xl border border-border bg-bg-base shadow-xl">
                  {unifiedDropdownItems.length === 0 ? (
                    <div className="p-4 text-center text-xs text-text-muted">
                      No matching stock found.
                    </div>
                  ) : (
                    unifiedDropdownItems.map((item) => (
                      <button
                        key={item.codeKey}
                        type="button"
                        onClick={() => {
                          if (item.nextCustomerLineId) {
                            handleAddCustomerLineFromSearch(
                              item.nextCustomerLineId,
                            );
                          } else if (item.canAddSpot) {
                            handleAddSpotFromSearch(item.stockCode);
                          }
                        }}
                        className="flex w-full cursor-pointer items-center justify-between gap-4 px-3.5 py-2.5 text-left transition hover:bg-bg-subtle"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="shrink-0 text-xs font-bold leading-relaxed text-text-primary">
                            {item.stockCode}
                          </span>
                          <span className="truncate py-0.5 text-xs leading-relaxed text-text-muted">
                            {item.description}
                          </span>
                          {item.liveNeedPairs > 0 && (
                            <span className="shrink-0 rounded-md bg-brand-subtle px-1.5 py-0.5 text-[11px] font-semibold text-brand">
                              Need {formatSets(item.liveNeedPairs)}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-xs font-semibold text-text-primary tabular-nums">
                          {formatSets(item.liveAvailPairs)}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Unified Selling Table (New Voucher Inline Style) */}
            <TableContainer className="bg-bg-base">
              <Thead>
                <Tr>
                  <Th className="w-10 !py-2 text-center">#</Th>
                  <Th className="min-w-[13rem] !py-2">Product</Th>
                  <Th
                    className="min-w-[14rem] !py-2"
                    title={EDITABLE_COLUMN_HINT}
                  >
                    <span>Color &amp; Qty</span> <EditMark />
                  </Th>
                  <Th className="w-28 !py-2 text-right">Sets / Pairs</Th>
                  <Th
                    className="w-32 !py-2 text-right"
                    title={EDITABLE_COLUMN_HINT}
                  >
                    <div className="leading-tight">
                      <div>
                        <span>Selling price</span> <EditMark />
                      </div>
                      <div className="text-[11px] font-normal text-text-muted">
                        MMK / THB
                      </div>
                    </div>
                  </Th>
                  <Th className="w-32 !py-2 text-right">Amount</Th>
                  <Th className="w-10 !py-2" aria-label="Remove" />
                </Tr>
              </Thead>

              <Tbody>
                {activeCustomerEntries.length === 0 && spotRows.length === 0 ? (
                  <Tr>
                    <Td
                      colSpan={7}
                      className="py-10 text-center text-sm text-text-muted"
                    >
                      Use the search bar above to add products.
                    </Td>
                  </Tr>
                ) : (
                  <>
                    {activeCustomerEntries.length > 0 && (
                      <>

                        {activeCustomerEntries.map((entry, idx) => {
                          const line = entry.line;
                          const lineId = line.voucher_line_id;
                          const wh = getRowLocation(lineId).trim();
                          const setSize = line.unit_conversions?.set ?? 6;
                          const selfEnteredText = breakdowns[lineId] ?? "";
                          const enteredPairs = selfEnteredText.trim()
                            ? colorQtyPairs(
                                selfEnteredText,
                                line.unit,
                                line.unit_conversions,
                              )
                            : 0;
                          const fullWhColors = wh
                            ? getWarehouseColorsForStockAtLocation(
                                allStock,
                                line.stock_code,
                                wh,
                              )
                            : {};
                          const remColors = remainingLineColorPairs(
                            line,
                            deliveredColorsByLineId.get(lineId),
                          );
                          const isOverride = Boolean(overrides[lineId]);
                          const price = getPriceForLine(line);
                          const amount =
                            enteredPairs > 0
                              ? pricedAmount(
                                  enteredPairs,
                                  line.unit,
                                  price.selling_price,
                                  line.unit_conversions,
                                )
                              : 0;
                          const cat = productOf(line.stock_code);
                          const metaDraft = productMetaDrafts[lineId];
                          const effectiveDisplayCode =
                            metaDraft?.display_stock_code ??
                            line.display_stock_code;
                          const rawGroups =
                            metaDraft?.inventory_groups ??
                            (cat?.product_groups?.length
                              ? cat.product_groups
                              : cat?.product_group
                                ? [cat.product_group]
                                : []);
                          const groups = groupLabelsFor(rawGroups);

                          return (
                            <Tr key={lineId}>
                              <Td className="text-center font-mono text-xs text-text-muted">
                                {idx + 1}
                              </Td>
                              <PopupCell
                                label={`Product ${idx + 1}`}
                                popupClassName="w-[22rem]"
                                display={
                                  <ProductCell
                                    stockCode={line.stock_code}
                                    displayCode={effectiveDisplayCode}
                                    groups={groups}
                                    description={
                                      line.description || cat?.description || ""
                                    }
                                    size="xs"
                                  />
                                }
                              >
                                {() => (
                                  <ProductLinePopup
                                    allowProductSelect={false}
                                    stockCode={line.stock_code}
                                    displayCode={effectiveDisplayCode}
                                    selectedGroups={rawGroups}
                                    description={
                                      line.description || cat?.description || ""
                                    }
                                    onStockCodeChange={() => undefined}
                                    onDisplayCodeChange={(nextCode) => {
                                      setProductMetaDrafts((prev) => ({
                                        ...prev,
                                        [lineId]: {
                                          ...prev[lineId],
                                          display_stock_code: nextCode,
                                        },
                                      }));
                                      void updateVoucherLineProductMeta(
                                        session,
                                        lineId,
                                        { display_stock_code: nextCode },
                                      ).then(() =>
                                        invalidateWholesaleVouchers(queryClient),
                                      );
                                    }}
                                    onGroupsChange={(nextGroups) => {
                                      setProductMetaDrafts((prev) => ({
                                        ...prev,
                                        [lineId]: {
                                          ...prev[lineId],
                                          inventory_groups: nextGroups,
                                          product_group: nextGroups[0] ?? "other",
                                        },
                                      }));
                                      void updateVoucherLineProductMeta(
                                        session,
                                        lineId,
                                        {
                                          inventory_groups: nextGroups,
                                          product_group: nextGroups[0] ?? "other",
                                        },
                                      ).then(() =>
                                        invalidateWholesaleVouchers(queryClient),
                                      );
                                    }}
                                  />
                                )}
                              </PopupCell>

                              <PopupCell
                                label={`Color & Qty ${idx + 1}`}
                                popupClassName="w-[28rem] sm:w-[32rem]"
                                display={
                                  enteredPairs > 0 ? (
                                    <div className="space-y-1">
                                      <ColorQuantityChips
                                        breakdown={selfEnteredText}
                                        unit={line.unit}
                                        conversions={line.unit_conversions}
                                      />
                                      <div className="text-[11px] text-text-muted">
                                        {wh || "No warehouse"}
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="inline-flex items-center rounded border border-dashed border-border/80 bg-bg-subtle/60 px-2 py-0.5 text-xs text-text-muted">
                                      {wh ? `Pick colors (${wh})` : "Select warehouse"}
                                    </span>
                                  )
                                }
                              >
                                {() => (
                                  <div className="space-y-3 p-1.5 text-xs">
                                    <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border/60 pb-2.5">
                                      <div className="min-w-[9rem] flex-1">
                                        <label className="mb-1 block text-[11px] font-medium text-text-muted">
                                          Warehouse
                                        </label>
                                        <Select
                                          value={wh}
                                          onChange={(e) =>
                                            setLineLocations((prev) => ({
                                              ...prev,
                                              [lineId]: e.target.value,
                                            }))
                                          }
                                        >
                                          <option value="">Select warehouse</option>
                                          {warehouseOptions.map((optionWh) => (
                                            <option key={optionWh} value={optionWh}>
                                              {optionWh}
                                            </option>
                                          ))}
                                        </Select>
                                      </div>
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        disabled={!wh}
                                        onClick={() => handleFillLine(lineId)}
                                        className="h-8 shrink-0 px-2.5 text-xs"
                                      >
                                        Fill ready
                                      </Button>
                                    </div>

                                    <PresetColorPicker
                                      value={selfEnteredText}
                                      onChange={(val) =>
                                        setBreakdowns((prev) => ({
                                          ...prev,
                                          [lineId]: val,
                                        }))
                                      }
                                      unit={line.unit}
                                      showUnit={false}
                                      className="border-0 bg-transparent p-0"
                                      allowed={
                                        isOverride
                                          ? fullWhColors
                                          : minColorMaps(remColors, fullWhColors)
                                      }
                                      conversions={line.unit_conversions}
                                      topContext={
                                        <div className="space-y-1.5">
                                          <label className="block text-xs font-semibold text-text-muted">
                                            In {wh || "warehouse"} (click to fill):
                                          </label>
                                          <ClickableWarehouseChips
                                            colorPairs={fullWhColors}
                                            currentBreakdown={selfEnteredText}
                                            unit={line.unit}
                                            conversions={line.unit_conversions}
                                            onPick={(val) =>
                                              setBreakdowns((prev) => ({
                                                ...prev,
                                                [lineId]: val,
                                              }))
                                            }
                                          />
                                        </div>
                                      }
                                      remaining={remColors}
                                      remainingLabel="Customer remaining:"
                                    />

                                    <div className="border-t border-border/60 pt-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setOverrides((prev) => ({
                                            ...prev,
                                            [lineId]: !prev[lineId],
                                          }))
                                        }
                                        className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary hover:text-text-primary"
                                      >
                                        <span
                                          className={cn(
                                            "flex h-4 w-4 items-center justify-center rounded border",
                                            isOverride
                                              ? "border-brand bg-brand text-white"
                                              : "border-border",
                                          )}
                                        >
                                          {isOverride && (
                                            <CheckIcon className="h-3 w-3" />
                                          )}
                                        </span>
                                        Allow any color in {wh || "warehouse"}
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </PopupCell>

                              <Td className="text-right font-mono text-xs tabular-nums">
                                {enteredPairs > 0
                                  ? formatSets(enteredPairs, line.unit_conversions)
                                  : "—"}
                              </Td>

                              <PopupCell
                                label={`Selling price ${idx + 1}`}
                                align="right"
                                popupClassName="w-72"
                                display={
                                  <SellingPriceDisplay
                                    currency={price.selling_currency_code}
                                    originalPrice={price.original_selling_price}
                                    exchangeRate={price.selling_exchange_rate}
                                    kyatPrice={price.selling_price}
                                    todayRate={todayRate}
                                  />
                                }
                              >
                                {() => (
                                  <div className="space-y-2.5 p-2 text-xs">
                                    <div className="inline-flex rounded-md border border-border p-0.5">
                                      {(["MMK", "THB"] as const).map((cur) => (
                                        <button
                                          key={cur}
                                          type="button"
                                          onClick={() =>
                                            setPriceDrafts((prev) => ({
                                              ...prev,
                                              [lineId]: {
                                                ...price,
                                                selling_currency_code: cur,
                                                selling_exchange_rate:
                                                  cur === "THB"
                                                    ? (price.selling_exchange_rate ??
                                                      (todayRate > 0 ? todayRate : null))
                                                    : null,
                                              },
                                            }))
                                          }
                                          className={cn(
                                            "cursor-pointer rounded px-2.5 py-0.5 font-medium",
                                            price.selling_currency_code === cur
                                              ? "bg-brand text-white"
                                              : "text-text-muted hover:text-text-primary",
                                          )}
                                        >
                                          {cur}
                                        </button>
                                      ))}
                                    </div>
                                    {price.selling_currency_code === "THB" ? (
                                      <div className="grid grid-cols-2 gap-2">
                                        <Input
                                          type="number"
                                          min={0}
                                          step="any"
                                          size="sm"
                                          label="Price (THB)"
                                          value={price.original_selling_price ?? ""}
                                          onChange={(e) => {
                                            const orig = Number(e.target.value) || 0;
                                            const rate =
                                              price.selling_exchange_rate || todayRate;
                                            setPriceDrafts((prev) => ({
                                              ...prev,
                                              [lineId]: {
                                                ...price,
                                                original_selling_price: orig,
                                                selling_price:
                                                  rate > 0
                                                    ? previewKyatAmount(orig, rate)
                                                    : price.selling_price,
                                              },
                                            }));
                                          }}
                                        />
                                        <RateField
                                          value={
                                            price.selling_exchange_rate ??
                                            (todayRate > 0 ? todayRate : "")
                                          }
                                          onChange={(rate) => {
                                            const orig =
                                              price.original_selling_price ?? 0;
                                            setPriceDrafts((prev) => ({
                                              ...prev,
                                              [lineId]: {
                                                ...price,
                                                selling_exchange_rate: rate,
                                                selling_price:
                                                  rate && rate > 0
                                                    ? previewKyatAmount(orig, rate)
                                                    : price.selling_price,
                                              },
                                            }));
                                          }}
                                        />
                                      </div>
                                    ) : (
                                      <Input
                                        type="number"
                                        min={0}
                                        step="any"
                                        size="sm"
                                        label="Price / pair (MMK)"
                                        value={price.selling_price || ""}
                                        onChange={(e) =>
                                          setPriceDrafts((prev) => ({
                                            ...prev,
                                            [lineId]: {
                                              ...price,
                                              selling_price:
                                                Number(e.target.value) || 0,
                                            },
                                          }))
                                        }
                                      />
                                    )}
                                  </div>
                                )}
                              </PopupCell>

                              <Td className="text-right font-mono text-xs font-semibold tabular-nums">
                                {amount > 0 ? formatKyat(amount) : "—"}
                              </Td>
                              <Td className="text-right">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    setAddedCustomerLineIds((prev) =>
                                      prev.filter((id) => id !== lineId),
                                    )
                                  }
                                  className="h-7 px-1.5 text-error hover:bg-error-subtle"
                                >
                                  <TrashIcon className="h-3.5 w-3.5" />
                                </Button>
                              </Td>
                            </Tr>
                          );
                        })}
                      </>
                    )}

                    {spotRows.length > 0 && (
                      <>
                        {spotRows.map((row, rowIdx) => {
                          const prod = companyStockProducts.find(
                            (p) => p.stockCode === row.stockCode,
                          );
                          const wh = row.location || "";
                          const whColors =
                            row.stockCode && wh
                              ? getWarehouseColorsForStockAtLocation(
                                  allStock,
                                  row.stockCode,
                                  wh,
                                )
                              : {};
                          const conversions =
                            productOf(row.stockCode)?.default_unit_conversions;
                          const usedByOthers: Record<string, number> = {};
                          for (const other of spotRows) {
                            if (
                              other.rowKey === row.rowKey ||
                              canonicalStockCode(other.stockCode) !==
                                canonicalStockCode(row.stockCode)
                            ) {
                              continue;
                            }
                            for (const [color, pairs] of Object.entries(
                              colorPairsForText(
                                other.colorBreakdown,
                                "set",
                                conversions,
                              ),
                            )) {
                              usedByOthers[color] =
                                (usedByOthers[color] ?? 0) + pairs;
                            }
                          }
                          const warehouseKey = `${canonicalStockCode(row.stockCode).toLowerCase()}@@${wh.trim().toLowerCase()}`;
                          const warehouseUsed =
                            enteredByWarehouseKey.get(warehouseKey) ?? {};
                          const ownColors = colorPairsForText(
                            row.colorBreakdown,
                            "set",
                            conversions,
                          );
                          const othersAtWarehouse = subtractColorBudgets(
                            warehouseUsed,
                            ownColors,
                          );
                          const allowedColors = prod
                            ? minColorMaps(
                                subtractColorBudgets(whColors, othersAtWarehouse),
                                subtractColorBudgets(
                                  prod.colorPairs,
                                  usedByOthers,
                                ),
                              )
                            : {};
                          const pairs = colorQtyPairs(
                            row.colorBreakdown,
                            "set",
                            conversions,
                          );
                          const amt =
                            pairs > 0
                              ? pricedAmount(
                                  pairs,
                                  "set",
                                  row.selling_price,
                                  conversions,
                                )
                              : 0;
                          const cat = productOf(row.stockCode);
                          const rawSpotGroups =
                            row.productGroups ??
                            (cat?.product_groups?.length
                              ? cat.product_groups
                              : cat?.product_group
                                ? [cat.product_group]
                                : []);
                          const groups = groupLabelsFor(rawSpotGroups);

                          return (
                            <Tr key={row.rowKey}>
                              <Td className="text-center font-mono text-xs text-text-muted">
                                {activeCustomerEntries.length + rowIdx + 1}
                              </Td>
                              <PopupCell
                                label={`Product ${activeCustomerEntries.length + rowIdx + 1}`}
                                popupClassName="w-[22rem]"
                                display={
                                  <ProductCell
                                    stockCode={row.stockCode}
                                    displayCode={row.displayCode}
                                    groups={groups}
                                    description={
                                      prod?.description || cat?.description || ""
                                    }
                                    size="xs"
                                  />
                                }
                              >
                                {() => (
                                  <ProductLinePopup
                                    allowProductSelect={false}
                                    stockCode={row.stockCode}
                                    displayCode={row.displayCode}
                                    selectedGroups={rawSpotGroups}
                                    description={
                                      prod?.description || cat?.description || ""
                                    }
                                    onStockCodeChange={() => undefined}
                                    onDisplayCodeChange={(nextCode) =>
                                      setSpotRows((prev) =>
                                        prev.map((r) =>
                                          r.rowKey === row.rowKey
                                            ? { ...r, displayCode: nextCode }
                                            : r,
                                        ),
                                      )
                                    }
                                    onGroupsChange={(nextGroups) =>
                                      setSpotRows((prev) =>
                                        prev.map((r) =>
                                          r.rowKey === row.rowKey
                                            ? { ...r, productGroups: nextGroups }
                                            : r,
                                        ),
                                      )
                                    }
                                  />
                                )}
                              </PopupCell>

                              <PopupCell
                                label={`Warehouse stock colors ${rowIdx + 1}`}
                                popupClassName="w-[28rem] sm:w-[32rem]"
                                display={
                                  pairs > 0 ? (
                                    <div className="space-y-1">
                                      <ColorQuantityChips
                                        breakdown={row.colorBreakdown}
                                        unit="set"
                                        conversions={conversions}
                                      />
                                      <div className="text-[11px] text-text-muted">
                                        {wh || "No warehouse"}
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="inline-flex items-center rounded border border-dashed border-border/80 bg-bg-subtle/60 px-2 py-0.5 text-xs text-text-muted">
                                      {wh ? `Pick colors (${wh})` : "Select warehouse"}
                                    </span>
                                  )
                                }
                              >
                                {() => (
                                  <div className="space-y-3 p-1.5 text-xs">
                                    <div className="border-b border-border/60 pb-2.5">
                                      <label className="mb-1 block text-[11px] font-medium text-text-muted">
                                        Warehouse
                                      </label>
                                      <Select
                                        value={wh}
                                        onChange={(e) =>
                                          setSpotRows((prev) =>
                                            prev.map((r) =>
                                              r.rowKey === row.rowKey
                                                ? { ...r, location: e.target.value }
                                                : r,
                                            ),
                                          )
                                        }
                                      >
                                        <option value="">Select warehouse</option>
                                        {warehouseOptions.map((optionWh) => (
                                          <option key={optionWh} value={optionWh}>
                                            {optionWh}
                                          </option>
                                        ))}
                                      </Select>
                                    </div>
                                    <PresetColorPicker
                                      value={row.colorBreakdown}
                                      onChange={(val) =>
                                        setSpotRows((prev) =>
                                          prev.map((r) =>
                                            r.rowKey === row.rowKey
                                              ? { ...r, colorBreakdown: val }
                                              : r,
                                          ),
                                        )
                                      }
                                      unit="set"
                                      showUnit={false}
                                      className="border-0 bg-transparent p-0"
                                      allowed={allowedColors}
                                      conversions={conversions}
                                      topContext={
                                        <div className="space-y-1.5">
                                          <label className="block text-xs font-semibold text-text-muted">
                                            In {wh || "warehouse"} (click to fill):
                                          </label>
                                          <ClickableWarehouseChips
                                            colorPairs={allowedColors}
                                            currentBreakdown={row.colorBreakdown}
                                            unit="set"
                                            conversions={conversions}
                                            onPick={(val) =>
                                              setSpotRows((prev) =>
                                                prev.map((r) =>
                                                  r.rowKey === row.rowKey
                                                    ? { ...r, colorBreakdown: val }
                                                    : r,
                                                ),
                                              )
                                            }
                                          />
                                        </div>
                                      }
                                    />
                                    <div className="border-t border-border/60 pt-2 text-[11px] text-text-muted">
                                      No remaining customer order — selling from free warehouse stock.
                                    </div>
                                  </div>
                                )}
                              </PopupCell>

                              <Td className="text-right font-mono text-xs tabular-nums">
                                {pairs > 0
                                  ? formatSets(pairs, conversions)
                                  : "—"}
                              </Td>

                              <PopupCell
                                label={`Selling price ${rowIdx + 1}`}
                                align="right"
                                popupClassName="w-72"
                                display={
                                  <SellingPriceDisplay
                                    currency={row.selling_currency_code}
                                    originalPrice={row.original_selling_price}
                                    exchangeRate={row.selling_exchange_rate}
                                    kyatPrice={row.selling_price}
                                    todayRate={todayRate}
                                  />
                                }
                              >
                                {() => (
                                  <div className="space-y-2.5 p-2 text-xs">
                                    <div className="inline-flex rounded-md border border-border p-0.5">
                                      {(["MMK", "THB"] as const).map((cur) => (
                                        <button
                                          key={cur}
                                          type="button"
                                          onClick={() =>
                                            setSpotRows((prev) =>
                                              prev.map((r) =>
                                                r.rowKey === row.rowKey
                                                  ? {
                                                      ...r,
                                                      selling_currency_code: cur,
                                                      selling_exchange_rate:
                                                        cur === "THB"
                                                          ? (r.selling_exchange_rate ??
                                                            (todayRate > 0
                                                              ? todayRate
                                                              : null))
                                                          : null,
                                                    }
                                                  : r,
                                              ),
                                            )
                                          }
                                          className={cn(
                                            "cursor-pointer rounded px-2.5 py-0.5 font-medium",
                                            row.selling_currency_code === cur
                                              ? "bg-brand text-white"
                                              : "text-text-muted hover:text-text-primary",
                                          )}
                                        >
                                          {cur}
                                        </button>
                                      ))}
                                    </div>
                                    {row.selling_currency_code === "THB" ? (
                                      <div className="grid grid-cols-2 gap-2">
                                        <Input
                                          type="number"
                                          min={0}
                                          step="any"
                                          size="sm"
                                          label="Price (THB)"
                                          value={row.original_selling_price ?? ""}
                                          onChange={(e) => {
                                            const orig = Number(e.target.value) || 0;
                                            const rate =
                                              row.selling_exchange_rate ||
                                              todayRate;
                                            setSpotRows((prev) =>
                                              prev.map((r) =>
                                                r.rowKey === row.rowKey
                                                  ? {
                                                      ...r,
                                                      original_selling_price: orig,
                                                      selling_price:
                                                        rate > 0
                                                          ? previewKyatAmount(
                                                              orig,
                                                              rate,
                                                            )
                                                          : r.selling_price,
                                                    }
                                                  : r,
                                              ),
                                            );
                                          }}
                                        />
                                        <RateField
                                          value={
                                            row.selling_exchange_rate ??
                                            (todayRate > 0 ? todayRate : "")
                                          }
                                          onChange={(rate) => {
                                            const orig =
                                              row.original_selling_price ?? 0;
                                            setSpotRows((prev) =>
                                              prev.map((r) =>
                                                r.rowKey === row.rowKey
                                                  ? {
                                                      ...r,
                                                      selling_exchange_rate: rate,
                                                      selling_price:
                                                        rate && rate > 0
                                                          ? previewKyatAmount(
                                                              orig,
                                                              rate,
                                                            )
                                                          : r.selling_price,
                                                    }
                                                  : r,
                                              ),
                                            );
                                          }}
                                        />
                                      </div>
                                    ) : (
                                      <Input
                                        type="number"
                                        min={0}
                                        step="any"
                                        size="sm"
                                        label="Price / pair (MMK)"
                                        value={row.selling_price || ""}
                                        onChange={(e) =>
                                          setSpotRows((prev) =>
                                            prev.map((r) =>
                                              r.rowKey === row.rowKey
                                                ? {
                                                    ...r,
                                                    selling_price:
                                                      Number(e.target.value) || 0,
                                                  }
                                                : r,
                                            ),
                                          )
                                        }
                                      />
                                    )}
                                  </div>
                                )}
                              </PopupCell>

                              <Td className="text-right font-mono text-xs font-semibold tabular-nums">
                                {amt > 0 ? formatKyat(amt) : "—"}
                              </Td>
                              <Td className="text-right">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    setSpotRows((prev) =>
                                      prev.filter((r) => r.rowKey !== row.rowKey),
                                    )
                                  }
                                  className="h-7 px-1.5 text-error hover:bg-error-subtle"
                                >
                                  <TrashIcon className="h-3.5 w-3.5" />
                                </Button>
                              </Td>
                            </Tr>
                          );
                        })}
                      </>
                    )}
                  </>
                )}
              </Tbody>

              {/* Connected 2-column summary in the table footer (right-aligned, matching Receipt) */}
              <tfoot>
                <tr className="border-t border-border">
                  <td
                    colSpan={4}
                    rowSpan={6}
                    className="bg-bg-subtle/70 align-top p-3"
                  >
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <div className="inline-flex items-center text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                          Note <EditMark />
                        </div>
                        <Input
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          maxLength={1000}
                          placeholder="Add a note for this sale"
                          aria-label="Sale note"
                          size="sm"
                          className="h-12 w-full border-border/60 bg-bg-base text-[13px] text-text-primary placeholder:text-text-muted"
                        />
                      </div>

                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                          Payment photos
                        </div>
                        <input
                          ref={paymentPhotoInputRef}
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            const files = Array.from(e.target.files ?? []);
                            if (files.length === 0) return;
                            setStagedPaymentPhotos((prev) => [
                              ...prev,
                              ...files.map((file) => ({
                                id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                                file,
                                previewUrl: URL.createObjectURL(file),
                              })),
                            ]);
                            e.target.value = "";
                          }}
                        />
                        <div className="flex flex-wrap items-center gap-2.5">
                          {savedPaymentPhotos.map((url, idx) => (
                            <div
                              key={`saved-${idx}-${url}`}
                              className="group relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-border bg-bg-base shadow-2xs transition hover:border-brand"
                            >
                              <button
                                type="button"
                                onClick={() => setPhotoViewerIndex(idx)}
                                className="h-full w-full cursor-pointer"
                                title="View payment photo"
                              >
                                <img
                                  src={getProductImageUrl(url) ?? url}
                                  alt={`Payment photo ${idx + 1}`}
                                  className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                                />
                                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100">
                                  <EyeIcon className="h-5 w-5 text-white drop-shadow-sm" />
                                </div>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setSavedPaymentPhotos((prev) =>
                                    prev.filter((_, i) => i !== idx),
                                  )
                                }
                                className="absolute top-1 right-1 z-10 cursor-pointer rounded-full bg-error/90 p-1 text-white opacity-100 shadow-xs transition-all hover:bg-error sm:opacity-0 sm:group-hover:opacity-100"
                                title="Delete photo"
                              >
                                <TrashIcon className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                          {stagedPaymentPhotos.map((item, idx) => (
                            <div
                              key={item.id}
                              className="group relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-border bg-bg-base shadow-2xs transition hover:border-brand"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setPhotoViewerIndex(savedPaymentPhotos.length + idx)
                                }
                                className="h-full w-full cursor-pointer"
                                title="View payment photo"
                              >
                                <img
                                  src={item.previewUrl}
                                  alt={`Payment photo ${idx + 1}`}
                                  className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                                />
                                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100">
                                  <EyeIcon className="h-5 w-5 text-white drop-shadow-sm" />
                                </div>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  URL.revokeObjectURL(item.previewUrl);
                                  setStagedPaymentPhotos((prev) =>
                                    prev.filter((p) => p.id !== item.id),
                                  );
                                }}
                                className="absolute top-1 right-1 z-10 cursor-pointer rounded-full bg-error/90 p-1 text-white opacity-100 shadow-xs transition-all hover:bg-error sm:opacity-0 sm:group-hover:opacity-100"
                                title="Delete photo"
                              >
                                <TrashIcon className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() => paymentPhotoInputRef.current?.click()}
                            className="flex h-20 w-20 shrink-0 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-brand/40 bg-brand-subtle/25 text-brand shadow-2xs transition-all hover:border-brand hover:bg-brand-subtle/50"
                          >
                            <PlusIcon className="mb-0.5 h-5 w-5" />
                            <span className="text-[10px] font-semibold">
                              Add photo
                            </span>
                          </button>
                        </div>
                        {stagedPaymentPhotos.length > 0 && (
                          <p className="text-[11px] text-text-muted">
                            {stagedPaymentPhotos.length}{" "}
                            {stagedPaymentPhotos.length === 1
                              ? "photo"
                              : "photos"}{" "}
                            attached.
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                  <Td className="!py-2 border-l border-border bg-bg-base text-xs font-medium text-text-muted">
                    Total Qty
                  </Td>
                  <Td
                    colSpan={2}
                    className="!py-2 bg-bg-base text-right font-mono text-xs font-semibold tabular-nums"
                  >
                    {totalEnteredPairs > 0
                      ? formatSets(totalEnteredPairs)
                      : "—"}
                  </Td>
                </tr>
                <tr>
                  <Td className="!py-2 border-t border-l border-border/70 bg-bg-base text-xs font-medium text-text-muted">
                    Subtotal
                  </Td>
                  <Td
                    colSpan={2}
                    className="!py-2 border-t border-border/70 bg-bg-base text-right font-mono text-xs font-semibold tabular-nums"
                  >
                    {subtotalAmount > 0 ? (
                      <div>
                        {hasThbItems ? (
                          <>
                            <div>{subtotalThb.toLocaleString()} THB</div>
                            <div className="text-[11px] font-normal text-text-muted">
                              {formatKyat(subtotalAmount)}
                            </div>
                          </>
                        ) : (
                          <div>{formatKyat(subtotalAmount)}</div>
                        )}
                      </div>
                    ) : (
                      "—"
                    )}
                  </Td>
                </tr>
                <tr>
                  <Td
                    className="!py-2 border-t border-l border-border/70 bg-bg-base text-xs font-medium text-text-muted"
                    title={EDITABLE_COLUMN_HINT}
                  >
                    <span>Discount</span> <EditMark />
                  </Td>
                  <PopupCell
                    label="Discount"
                    align="right"
                    colSpan={2}
                    className="border-t border-border/70 bg-bg-base"
                    popupClassName="w-72"
                    display={
                      discountKyat > 0 ? (
                        <div className="text-right font-mono tabular-nums">
                          {discountThb > 0 ? (
                            <>
                              <div className="text-[13px] font-medium text-text-primary">
                                − {discountThb.toLocaleString()} THB
                              </div>
                              <div className="text-[11px] text-text-muted">
                                − {formatKyat(discountKyat)}
                              </div>
                            </>
                          ) : (
                            <div className="text-[13px] font-medium text-text-primary">
                              − {formatKyat(discountKyat)}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="inline-flex items-center rounded border border-dashed border-border/80 bg-bg-subtle/60 px-2 py-0.5 text-xs text-text-muted">
                          None
                        </span>
                      )
                    }
                  >
                    {() => (
                      <div className="space-y-2.5 p-2 text-xs">
                        <div className="inline-flex rounded-md border border-border p-0.5">
                          {(
                            [
                              { id: "none" as const, label: "None" },
                              { id: "amount" as const, label: "MMK" },
                              { id: "baht" as const, label: "THB" },
                              { id: "percent" as const, label: "%" },
                            ] as const
                          ).map((k) => (
                            <button
                              key={k.id}
                              type="button"
                              onClick={() => {
                                setDiscountKind(k.id);
                                if (k.id === "none") setDiscountValue(0);
                              }}
                              className={cn(
                                "cursor-pointer rounded px-2 py-0.5 font-medium",
                                discountKind === k.id
                                  ? "bg-brand text-white"
                                  : "text-text-muted hover:text-text-primary",
                              )}
                            >
                              {k.label}
                            </button>
                          ))}
                        </div>
                        {discountKind !== "none" && (
                          <div className="grid grid-cols-2 items-end gap-2">
                            <Input
                              type="number"
                              min={0}
                              step="any"
                              size="sm"
                              label={
                                discountKind === "baht"
                                  ? "THB"
                                  : discountKind === "percent"
                                    ? "Percent (%)"
                                    : "Amount (MMK)"
                              }
                              value={discountValue || ""}
                              placeholder="Value"
                              onChange={(e) =>
                                setDiscountValue(Number(e.target.value) || 0)
                              }
                            />
                            {discountKind === "baht" && (
                              <RateField
                                value={
                                  discountRate ??
                                  (todayRate > 0 ? todayRate : "")
                                }
                                onChange={(r) => setDiscountRate(r)}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </PopupCell>
                </tr>
                <tr>
                  <Td className="!py-2 border-t border-l border-border/70 bg-bg-subtle/40 text-xs font-semibold text-text-primary">
                    Net Total
                  </Td>
                  <Td
                    colSpan={2}
                    className="!py-2 border-t border-border/70 bg-bg-subtle/40 text-right font-mono text-[13px] font-bold text-brand tabular-nums"
                  >
                    {netTotal > 0 ? (
                      <div>
                        {hasThbItems ? (
                          <>
                            <div>{netTotalThb.toLocaleString()} THB</div>
                            <div className="text-[11px] font-normal text-text-muted">
                              {formatKyat(netTotal)}
                            </div>
                          </>
                        ) : (
                          <div>{formatKyat(netTotal)}</div>
                        )}
                      </div>
                    ) : (
                      "—"
                    )}
                  </Td>
                </tr>
                <tr>
                  <Td
                    className="!py-2 border-t border-l border-border/70 bg-bg-base text-xs font-medium text-text-muted"
                    title={EDITABLE_COLUMN_HINT}
                  >
                    <span>Paid</span> <EditMark />
                  </Td>
                  <PopupCell
                    label="Paid"
                    align="right"
                    colSpan={2}
                    className="border-t border-border/70 bg-bg-base"
                    popupClassName="w-72"
                    display={
                      paidKyat > 0 ? (
                        <div className="text-right font-mono tabular-nums">
                          {paidThb > 0 ? (
                            <>
                              <div className="text-[13px] font-medium text-success">
                                {paidThb.toLocaleString()} THB
                              </div>
                              <div className="text-[11px] text-text-muted">
                                {formatKyat(paidKyat)}
                              </div>
                            </>
                          ) : (
                            <div className="text-[13px] font-medium text-success">
                              {formatKyat(paidKyat)}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="inline-flex items-center rounded border border-dashed border-border/80 bg-bg-subtle/60 px-2 py-0.5 text-xs text-text-muted">
                          None
                        </span>
                      )
                    }
                  >
                    {() => (
                      <div className="space-y-2.5 p-2 text-xs">
                        <div className="inline-flex rounded-md border border-border p-0.5">
                          {(
                            [
                              { id: "none" as const, label: "None" },
                              { id: "amount" as const, label: "MMK" },
                              { id: "baht" as const, label: "THB" },
                            ] as const
                          ).map((k) => (
                            <button
                              key={k.id}
                              type="button"
                              onClick={() => {
                                setPaidKind(k.id);
                                if (k.id === "none") setPaidValue(0);
                              }}
                              className={cn(
                                "cursor-pointer rounded px-2 py-0.5 font-medium",
                                paidKind === k.id
                                  ? "bg-brand text-white"
                                  : "text-text-muted hover:text-text-primary",
                              )}
                            >
                              {k.label}
                            </button>
                          ))}
                        </div>
                        {paidKind !== "none" && (
                          <div className="grid grid-cols-2 items-end gap-2">
                            <Input
                              type="number"
                              min={0}
                              step="any"
                              size="sm"
                              label={
                                paidKind === "baht" ? "THB" : "Amount (MMK)"
                              }
                              value={paidValue || ""}
                              placeholder="Value"
                              onChange={(e) =>
                                setPaidValue(Number(e.target.value) || 0)
                              }
                            />
                            {paidKind === "baht" && (
                              <RateField
                                value={
                                  paidRate ?? (todayRate > 0 ? todayRate : "")
                                }
                                onChange={(r) => setPaidRate(r)}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </PopupCell>
                </tr>
                <tr>
                  <Td className="!py-2.5 border-t border-l border-border bg-bg-subtle text-xs font-semibold text-text-primary">
                    Balance
                  </Td>
                  <Td
                    colSpan={2}
                    className="!py-2.5 border-t border-border bg-bg-subtle text-right font-mono text-[13px] font-bold text-text-primary tabular-nums"
                  >
                    {netTotal > 0 ? (
                      <div>
                        {hasThbItems ? (
                          <>
                            <div>{balanceThb.toLocaleString()} THB</div>
                            <div className="text-[11px] font-normal text-text-muted">
                              {formatKyat(balanceDue)}
                            </div>
                          </>
                        ) : (
                          <div>{formatKyat(balanceDue)}</div>
                        )}
                      </div>
                    ) : (
                      "—"
                    )}
                  </Td>
                </tr>
              </tfoot>
            </TableContainer>
          </>
        )}
      </div>

      {editProductCode && (
        <QuickEditProductModal
          mode="edit"
          stockCode={editProductCode}
          onSaved={() => {
            void invalidateWholesaleVouchers(queryClient);
          }}
          onClose={() => {
            setEditProductCode(null);
          }}
        />
      )}

      <MyanmarVoucherReceiptModal
        open={receiptOpen}
        data={lastReceipt}
        onClose={() => setReceiptOpen(false)}
      />

      <ConfirmDialog
        isOpen={deleteSaleOpen}
        title="Delete sale"
        message={
          selectedHistoryGroup
            ? `Delete this entire sale of ${formatSets(selectedHistoryGroup.totalPairs)} (${selectedHistoryGroup.items.length} ${selectedHistoryGroup.items.length === 1 ? "item" : "items"})? Warehouse stock will be restored.`
            : ""
        }
        confirmLabel="Delete sale"
        confirmVariant="destructive"
        loading={saving}
        onConfirm={() => void handleConfirmDeleteHistorySale()}
        onCancel={() => setDeleteSaleOpen(false)}
      />

      <ProductPhotoViewerModal
        isOpen={photoViewerIndex !== null}
        onClose={() => setPhotoViewerIndex(null)}
        stockCode={customerName}
        description="Payment photos"
        initialIndex={photoViewerIndex ?? 0}
        photos={[
          ...savedPaymentPhotos.map((url, idx) => ({
            id: `saved-${idx}`,
            url: getProductImageUrl(url) ?? url,
          })),
          ...stagedPaymentPhotos.map((p) => ({
            id: p.id,
            url: p.previewUrl,
          })),
        ]}
        onAddPhotos={(files) => {
          setStagedPaymentPhotos((prev) => [
            ...prev,
            ...files.map((file) => ({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              file,
              previewUrl: URL.createObjectURL(file),
            })),
          ]);
        }}
        onDeletePhoto={(_idx, photo) => {
          const target = stagedPaymentPhotos.find((p) => p.id === photo.id);
          if (target) URL.revokeObjectURL(target.previewUrl);
          setStagedPaymentPhotos((prev) => {
            const next = prev.filter((p) => p.id !== photo.id);
            if (next.length === 0) setPhotoViewerIndex(null);
            return next;
          });
        }}
      />
    </div>
  );
}

export default CustomerDeliverPage;
