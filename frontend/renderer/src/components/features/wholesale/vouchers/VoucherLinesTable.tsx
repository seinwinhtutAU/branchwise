import { ChipsWithTotal } from "@renderer/components/features/wholesale/shared/ChipsWithTotal";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@renderer/lib/utils";
import {
  EDITABLE_COLUMN_HINT,
  EditMark,
} from "@renderer/components/features/wholesale/shared/ui";
import { Button } from "@renderer/components/ui/Button";
import { IconButton } from "@renderer/components/ui/IconButton";
import { Input } from "@renderer/components/ui/Input";
import { RateField } from "@renderer/components/features/wholesale/shared/RateField";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  EyeIcon,
  PlusIcon,
  SortIcon,
  TrashIcon,
} from "@renderer/components/ui/icons";
import { getProductImageUrl } from "../masterData/masterDataApi";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import {
  addCustomerName,
  useCustomerNames,
  canonicalStockCode,
  productOf,
} from "@renderer/components/features/wholesale/masterData/masterData";
import { SuggestInput } from "@renderer/components/features/wholesale/shared/ui";
import { GROUP_LABELS } from "@renderer/components/features/wholesale/shared/products";
import {
  PAIRS_PER,
  formatSets,
  formatTotalSets,
  pricedAmount,
} from "@renderer/components/features/wholesale/shared/units";
import {
  colorQtyPairs,
  formatKyat,
  type SaveControl,
} from "@renderer/components/features/wholesale/shared/shared";
import {
  discountAmount,
  type DiscountSetting,
  type SupplierVoucherLine,
} from "@renderer/components/features/wholesale/vouchers/supplierVouchers";
import { ProductCell } from "../shared/ProductCell";
import { ProductLinePopup } from "../shared/ProductLinePopup";
import { CustomerAllocationModal } from "./CustomerAllocationModal";
import {
  expandGroupedProductRows,
  groupVoucherLinesByProduct,
  remainingStockColorsForRow,
  type CustomerAllocation,
  type GroupedProductRow,
} from "./voucherProductGrouping";
import { QuickEditProductModal } from "../products/QuickEditProductModal";
import { PresetColorPicker } from "../orders/PresetColorPicker";
import { PopupCell } from "../receiving/PopupCell";
import { type ProductSortOrder, sortVoucherLines } from "./productSort";
import { formatBaht, lineBahtTotal, voucherBaht } from "../shared/baht";
import { isForeignCurrency, previewKyatAmount } from "../shared/currency";

function emptyLine(defaultCustomer = ""): SupplierVoucherLine {
  return {
    voucher_line_id: `vl-new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    stock_code: "",
    description: "",
    product_group: "man",
    product_groups: [],
    unit: "set",
    unit_conversions: PAIRS_PER,
    color_breakdown: "",
    quantity_pairs: 0,
    received_quantity_pairs: 0,
    lost_quantity_pairs: 0,
    buying_price: 0,
    currency_code: "MMK",
    original_buying_price: null,
    exchange_rate: null,
    customer_name: defaultCustomer,
    selling_price: 0,
    selling_currency_code: "MMK",
    original_selling_price: null,
    selling_exchange_rate: null,
    delivered_quantity_pairs: 0,
    color_override: false,
  };
}

/** The products ordered on a voucher, as a spreadsheet. Product and colours open a small
 *  popup when clicked; price cells are typed straight in. Nothing is saved until
 *  "Save changes" is pressed. */
/** Nothing counts as a discount until it has an amount (and, in Baht, a rate). */
function settled(discount: DiscountSetting): DiscountSetting {
  const worth =
    discount.value > 0 &&
    (discount.kind !== "baht" || (discount.rate ?? 0) > 0);
  return worth ? discount : { kind: "none", value: 0, rate: null };
}

export function VoucherLinesTable({
  lines,
  todayRate,
  mode = "record",
  onDraftChange,
  addRowTick = 0,
  saving = false,
  isPending = () => false,
  onSave = async () => {},
  onSaveControl,
  onDraftLines,
  onRemoveLines = () => {},
  renderRelated,
  discount,
  onDiscountChange,
  note = "",
  onNoteChange,
  defaultCustomer = "",
  readOnly = false,
  voucherPhotoCount = 0,
  voucherPhotoUrls = [],
  voucherCoverUrl = null,
  onOpenPhotos,
  onAddPhotos,
  onDeletePhoto,
}: {
  lines: SupplierVoucherLine[];
  todayRate: number;
  /** "new": the voucher is still being made — rows are handed to `onDraftChange` as they
   *  change, every row can simply be removed, and nothing is saved here. */
  mode?: "record" | "new";
  onDraftChange?: (lines: SupplierVoucherLine[]) => void;
  /** "new" mode: bump this to add an empty row (the page puts the Add product button). */
  addRowTick?: number;
  saving?: boolean;
  isPending?: (lineId: string) => boolean;
  /** Resolves to false when the save failed, so the edits are kept. */
  onSave?: (
    lines: SupplierVoucherLine[],
    note: string,
    discount?: DiscountSetting,
  ) => Promise<boolean | void>;
  onSaveControl?: (control: SaveControl) => void;
  /** The rows as they are on screen while they have unsaved edits, else null, so the page
   *  around the table can show the same quantity and total. */
  onDraftLines?: (lines: SupplierVoucherLine[] | null) => void;
  onRemoveLines?: (lineIds: ReadonlySet<string>) => void;
  /** The icon that lists open orders / vouchers sharing this line's product. */
  renderRelated?: (line: SupplierVoucherLine) => React.ReactNode;
  /** The supplier's discount on the whole voucher, shown under the lines' total. */
  discount?: DiscountSetting;
  /** When given, the discount row is always there and its amount can be edited in a popup. */
  onDiscountChange?: (next: DiscountSetting) => void | Promise<void>;
  /** A free-form note for the whole voucher, shown beneath its lines total. */
  note?: string;
  onNoteChange?: (note: string) => void;
  /** Default customer applied to newly added rows. */
  defaultCustomer?: string;
  /** Disable all editing (for review / read-only views). */
  readOnly?: boolean;
  /** Voucher-level photo count, URLs, and cover URL for the inline photo tiles. */
  voucherPhotoCount?: number;
  voucherPhotoUrls?: string[];
  voucherCoverUrl?: string | null;
  onOpenPhotos?: (index?: number) => void;
  onAddPhotos?: (files: File[]) => Promise<void> | void;
  onDeletePhoto?: (rawUrl: string) => Promise<void> | void;
}): React.JSX.Element {
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<SupplierVoucherLine[]>(lines);
  const [noteDraft, setNoteDraft] = useState(note);
  const [defaultRate, setDefaultRate] = useState(todayRate);
  useEffect(() => setDefaultRate(todayRate), [todayRate]);
  const customerNames = useCustomerNames();
  const [productModal, setProductModal] = useState<
    | { mode: "edit"; stockCode: string }
    | { mode: "add"; lineId: string; initialStockCode: string }
    | null
  >(null);
  // A new empty row isn't flagged as wrong until the user has started filling it in.
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const linesKey = JSON.stringify(lines);
  // Edits are kept when the page's data refreshes for some other reason (a delivery, a
  // count at the gate, ...); the table only starts over from the saved lines when nothing
  // was changed here, or right after a save.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const noteRef = useRef(note);
  const noteDraftRef = useRef(noteDraft);
  noteDraftRef.current = noteDraft;
  const syncedKey = useRef(linesKey);
  const savingNow = useRef(false);
  useEffect(() => {
    const edited = JSON.stringify(draftRef.current) !== syncedKey.current;
    syncedKey.current = linesKey;
    if (!edited || savingNow.current || mode === "new") setDraft(lines);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey]);

  useEffect(() => {
    if (noteDraftRef.current === noteRef.current) setNoteDraft(note);
    noteRef.current = note;
  }, [note]);

  // A blank row that was added and never filled in is not an edit and is not saved.
  const savedIds = new Set(lines.map((line) => line.voucher_line_id));
  const isBlankNew = (line: SupplierVoucherLine): boolean =>
    !savedIds.has(line.voucher_line_id) &&
    !line.stock_code.trim() &&
    line.quantity_pairs <= 0;
  const real = draft.filter((line) => !isBlankNew(line));
  const [discountDraft, setDiscountDraft] = useState<
    DiscountSetting | undefined
  >(discount);
  const discountDirty = Boolean(
    discount &&
      discountDraft &&
      JSON.stringify(settled(discountDraft)) !==
        JSON.stringify(settled(discount)),
  );
  const dirty =
    JSON.stringify(real) !== linesKey || noteDraft !== note || discountDirty;
  const isNewVoucher = mode === "new";
  const firstTick = useRef(addRowTick);
  const shouldScrollRef = useRef(false);
  const lastRowRef = useRef<HTMLTableRowElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  function handleAddProduct(): void {
    shouldScrollRef.current = true;
    setDraft((current) => [...current, emptyLine(defaultCustomer)]);
  }

  useEffect(() => {
    if (addRowTick === firstTick.current) return;
    firstTick.current = addRowTick;
    shouldScrollRef.current = true;
    setDraft((current) => [...current, emptyLine(defaultCustomer)]);
  }, [addRowTick, defaultCustomer]);

  useEffect(() => {
    if (isNewVoucher && JSON.stringify(draft) !== linesKey)
      onDraftChange?.(draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);
  const [productSort, setProductSort] = useState<ProductSortOrder>("none");
  const visible = draft.filter((line) => !isPending(line.voucher_line_id));

  useEffect(() => {
    if (shouldScrollRef.current) {
      shouldScrollRef.current = false;
      if (tableScrollRef.current) {
        tableScrollRef.current.scrollTop = tableScrollRef.current.scrollHeight;
      }
      if (lastRowRef.current) {
        lastRowRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
        const trigger =
          lastRowRef.current.querySelector<HTMLButtonElement>("button");
        trigger?.focus({ preventScroll: true });
      }
    }
  }, [draft.length]);
  const sortedVisible = useMemo(
    () => sortVoucherLines(visible, productSort),
    [visible, productSort],
  );
  const groupedRows = useMemo(
    () => groupVoucherLinesByProduct(sortedVisible),
    [sortedVisible],
  );
  const [allocModalRowKey, setAllocModalRowKey] = useState<string | null>(null);
  const allocModalRow = useMemo(
    () => groupedRows.find((r) => r.rowKey === allocModalRowKey) ?? null,
    [groupedRows, allocModalRowKey],
  );

  function rowLineIds(row: GroupedProductRow): Set<string> {
    const ids = new Set<string>([row.baseLine.voucher_line_id]);
    if (row.stockLineId) ids.add(row.stockLineId);
    for (const a of row.allocations) {
      if (a.voucher_line_id) ids.add(a.voucher_line_id);
    }
    return ids;
  }

  function replaceGroupedRow(
    row: GroupedProductRow,
    nextRow: GroupedProductRow,
  ): void {
    const ids = rowLineIds(row);
    const expanded = expandGroupedProductRows([nextRow]);
    setTouched((current) => {
      const next = new Set(current);
      for (const id of ids) next.add(id);
      return next;
    });
    setDraft((current) => {
      const firstIdx = current.findIndex((l) => ids.has(l.voucher_line_id));
      const remaining = current.filter((l) => !ids.has(l.voucher_line_id));
      if (firstIdx === -1) return [...remaining, ...expanded];
      const before = current
        .slice(0, firstIdx)
        .filter((l) => !ids.has(l.voucher_line_id));
      const after = current
        .slice(firstIdx)
        .filter((l) => !ids.has(l.voucher_line_id));
      return [...before, ...expanded, ...after];
    });
  }

  function patchGroupedProduct(
    row: GroupedProductRow,
    patch: Partial<SupplierVoucherLine>,
  ): void {
    const ids = rowLineIds(row);
    setTouched((current) => {
      const next = new Set(current);
      for (const id of ids) next.add(id);
      return next;
    });
    setDraft((current) =>
      current.map((line) =>
        ids.has(line.voucher_line_id) ? { ...line, ...patch } : line,
      ),
    );
  }

  const { duplicateKeys } = useMemo(() => {
    const keyCounts = new Map<string, number>();
    const byProduct = new Map<string, { code: string; count: number; pairs: number }>();
    for (const line of real) {
      const cCode = canonicalStockCode(line.stock_code).trim().toLowerCase();
      if (!cCode) continue;
      const custKey = (line.customer_name ?? "").trim().toLowerCase();
      const pairKey = `${cCode}::${custKey}`;
      keyCounts.set(pairKey, (keyCounts.get(pairKey) ?? 0) + 1);
      const entry = byProduct.get(cCode) ?? {
        code: (line.display_stock_code || line.stock_code).trim().toUpperCase(),
        count: 0,
        pairs: 0,
      };
      entry.count += 1;
      entry.pairs += line.quantity_pairs;
      byProduct.set(cCode, entry);
    }
    const dups = new Set<string>();
    for (const [k, cnt] of keyCounts.entries()) {
      if (cnt > 1) dups.add(k);
    }
    return { duplicateKeys: dups };
  }, [real]);

  function toggleProductSort(): void {
    setProductSort((current) =>
      current === "none" ? "asc" : current === "asc" ? "desc" : "none",
    );
  }

  function patchLine(id: string, patch: Partial<SupplierVoucherLine>): void {
    setTouched((current) => new Set(current).add(id));
    setDraft((current) =>
      current.map((line) =>
        line.voucher_line_id === id ? { ...line, ...patch } : line,
      ),
    );
  }

  function setStockCode(row: GroupedProductRow, code: string): void {
    const known = productOf(code);
    const groups =
      known?.product_groups && known.product_groups.length > 0
        ? known.product_groups
        : known && known.product_group !== "other"
          ? [GROUP_LABELS[known.product_group] ?? known.product_group]
          : [];
    patchGroupedProduct(
      row,
      known
        ? {
            stock_code: known.stock_code,
            display_stock_code: code.trim().toUpperCase(),
            description: known.description,
            product_group: known.product_group,
            inventory_groups: groups,
            product_groups: groups,
            unit_conversions: known.default_unit_conversions ?? PAIRS_PER,
          }
        : {
            stock_code: code,
            display_stock_code: code,
            inventory_groups: [],
            product_groups: [],
          },
    );
  }

  const totalPairs = visible.reduce(
    (sum, line) => sum + line.quantity_pairs,
    0,
  );
  const totalAmount = visible.reduce(
    (sum, line) =>
      sum +
      pricedAmount(
        line.quantity_pairs,
        line.unit,
        line.buying_price || 0,
        line.unit_conversions,
      ),
    0,
  );
  const totalVoucherSell = visible.reduce(
    (sum, line) =>
      sum +
      pricedAmount(
        line.quantity_pairs,
        line.unit,
        line.selling_price || 0,
        line.unit_conversions,
      ),
    0,
  );
  const totalVoucherSellBaht = visible.reduce((sum, line) => {
    if (
      !isForeignCurrency(line.selling_currency_code ?? "MMK") ||
      (line.original_selling_price ?? 0) <= 0
    ) {
      return sum;
    }
    return (
      sum +
      pricedAmount(
        line.quantity_pairs,
        line.unit,
        line.original_selling_price ?? 0,
        line.unit_conversions,
      )
    );
  }, 0);
  // Discount edits stay in local draft and save together with the voucher when Save is clicked.
  const discountProp = JSON.stringify(discount ?? null);
  const lastSubmittedDiscountRef = useRef<string | null>(null);
  useEffect(() => {
    setDiscountDraft(discount);
    lastSubmittedDiscountRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discountProp]);
  const shownDiscount = discountDraft ?? discount;
  const discountKyat = shownDiscount
    ? discountAmount(
        shownDiscount.kind,
        shownDiscount.value,
        totalAmount,
        shownDiscount.rate,
      )
    : 0;
  // What the lines priced in Baht come to in Baht (a supplier is paid in Baht).
  const bahtBefore = voucherBaht(visible);
  const bahtAfter = voucherBaht(visible, shownDiscount);
  const discountBaht =
    shownDiscount?.kind === "baht" && shownDiscount.value > 0
      ? shownDiscount.value
      : shownDiscount?.kind === "percent" && bahtBefore.baht > 0
        ? Math.max(0, bahtBefore.baht - bahtAfter.baht)
        : 0;
  function handOverDiscount(): void {
    if (!discountDraft || !onDiscountChange) return;
    const next = settled(discountDraft);
    const nextKey = JSON.stringify(next);
    if (
      nextKey !==
        JSON.stringify(settled(discount ?? { kind: "none", value: 0 })) &&
      nextKey !== lastSubmittedDiscountRef.current
    ) {
      lastSubmittedDiscountRef.current = nextKey;
      void onDiscountChange(next);
    }
  }
  const incomplete = real.some(
    (line) => !line.stock_code.trim() || line.quantity_pairs <= 0,
  );

  const draftKey = JSON.stringify(real);
  useEffect(() => {
    onDraftLines?.(
      dirty ? real.filter((line) => !isPending(line.voucher_line_id)) : null,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, draftKey]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => onDraftLines?.(null), []);

  const saveRef = useRef<() => Promise<boolean>>(async () => true);
  saveRef.current = () => {
    savingNow.current = true;
    return Promise.resolve(
      onSave(real, noteDraft, discountDraft ? settled(discountDraft) : undefined),
    )
      .then((ok) => {
        // Saved: what is on screen is now the saved version, even if the server hands
        // back the very same data as before.
        if (ok !== false) setDraft(linesRef.current);
        return ok !== false;
      })
      .finally(() => {
        savingNow.current = false;
      });
  };
  const canSave = !incomplete && duplicateKeys.size === 0;
  useEffect(() => {
    onSaveControl?.({
      dirty,
      canSave,
      saving,
      save: () => saveRef.current(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, canSave, saving]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg-base">
      {!isNewVoucher && !readOnly && (
        <div className="flex items-center justify-end gap-2 px-3 py-1.5 sm:px-4">
          <Button
            size="sm"
            onClick={handleAddProduct}
            className="h-7 gap-1 px-2.5 text-[13px]"
          >
            <PlusIcon className="h-3 w-3" />
            Add product
          </Button>
        </div>
      )}

      <div
        ref={tableScrollRef}
        className={cn(
          "min-h-0 flex-1 overflow-auto",
          !isNewVoucher && "px-3 pb-3 sm:px-4",
        )}
      >
        <TableContainer className="rounded-none border-x border-b border-border shadow-none">
          <Thead className="relative">
            <Tr>
              <Th className="w-10 !py-1 text-center">#</Th>
              <Th className="min-w-[13rem] !py-1 select-none">
                <div className="flex items-center justify-between gap-1">
                  <span
                    title={readOnly ? undefined : EDITABLE_COLUMN_HINT}
                    className="inline-flex items-center"
                  >
                    Product {!readOnly && <EditMark />}
                  </span>
                  <button
                    type="button"
                    onClick={toggleProductSort}
                    className={cn(
                      "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                      productSort !== "none"
                        ? "bg-brand/15 text-brand font-semibold"
                        : "text-text-muted hover:text-text-primary hover:bg-bg-subtle",
                    )}
                    title={
                      productSort === "none"
                        ? "Sort products (A-Z, numbers after)"
                        : productSort === "asc"
                          ? "Sorted A-Z (numbers after). Click for Z-A"
                          : "Sorted Z-A. Click to restore original order"
                    }
                  >
                    <span>
                      {productSort === "asc"
                        ? "A-Z"
                        : productSort === "desc"
                          ? "Z-A"
                          : "Sort"}
                    </span>
                    {productSort === "asc" ? (
                      <ChevronUpIcon className="h-3 w-3" />
                    ) : productSort === "desc" ? (
                      <ChevronDownIcon className="h-3 w-3" />
                    ) : (
                      <SortIcon className="w-3 h-3 opacity-60" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </Th>
              <Th
                className="min-w-[10rem] !py-1"
                title={readOnly ? undefined : EDITABLE_COLUMN_HINT}
              >
                Customer {!readOnly && <EditMark />}
              </Th>
              <Th
                className="min-w-[13rem] !py-1"
                title={readOnly ? undefined : EDITABLE_COLUMN_HINT}
              >
                Colors &amp; quantities {!readOnly && <EditMark />}
              </Th>
              <Th
                className="w-32 !py-1 text-right"
                title={readOnly ? undefined : EDITABLE_COLUMN_HINT}
              >
                <div className="leading-tight">
                  <div>
                    <span>Buying price</span> {!readOnly && <EditMark />}
                  </div>
                  <div className="text-[11px] font-normal text-text-muted">
                    MMK / THB
                  </div>
                </div>
              </Th>
              <Th
                className="w-32 !py-1 text-right"
                title={readOnly ? undefined : EDITABLE_COLUMN_HINT}
              >
                <div className="leading-tight">
                  <div>
                    <span>Selling price</span> {!readOnly && <EditMark />}
                  </div>
                  <div className="text-[11px] font-normal text-text-muted">
                    MMK / THB
                  </div>
                </div>
              </Th>
              <Th className="min-w-[8rem] !py-1 text-right">
                <div className="leading-tight">
                  <div>Total Buy</div>
                  <div className="text-[11px] font-normal text-text-muted">
                    MMK / THB
                  </div>
                </div>
              </Th>
              <Th className="min-w-[8rem] !py-1 text-right">
                <div className="leading-tight">
                  <div>Total Sell</div>
                  <div className="text-[11px] font-normal text-text-muted">
                    MMK / THB
                  </div>
                </div>
              </Th>
              {!readOnly && (
                <Th className="w-[5.5rem] !py-1" aria-label="Actions" />
              )}
            </Tr>
          </Thead>
          <Tbody>
            {groupedRows.map((row, index) => {
              const line = row.baseLine;
              const allocs = row.allocations;
              const isSplit = allocs.length > 1;
              const singleAlloc = allocs.length === 1 ? allocs[0] : null;
              const { totalPairs: stockLeftPairs } = remainingStockColorsForRow(
                line.color_breakdown,
                line.unit,
                line.unit_conversions,
                allocs,
              );
              const lineTotal = pricedAmount(
                line.quantity_pairs,
                line.unit,
                line.buying_price || 0,
                line.unit_conversions,
              );
              const totalSellAmount =
                allocs.length > 0
                  ? allocs.reduce(
                      (sum, a) =>
                        sum +
                        pricedAmount(
                          colorQtyPairs(
                            a.color_breakdown,
                            line.unit,
                            line.unit_conversions,
                          ),
                          line.unit,
                          a.selling_price || 0,
                          line.unit_conversions,
                        ),
                      0,
                    )
                  : pricedAmount(
                      line.quantity_pairs,
                      line.unit,
                      line.selling_price || 0,
                      line.unit_conversions,
                    );
              const totalSellBaht =
                allocs.length > 0
                  ? allocs.reduce((sum, a) => {
                      if (
                        !isForeignCurrency(a.selling_currency_code) ||
                        (a.original_selling_price ?? 0) <= 0
                      ) {
                        return sum;
                      }
                      return (
                        sum +
                        pricedAmount(
                          colorQtyPairs(
                            a.color_breakdown,
                            line.unit,
                            line.unit_conversions,
                          ),
                          line.unit,
                          a.original_selling_price ?? 0,
                          line.unit_conversions,
                        )
                      );
                    }, 0)
                  : isForeignCurrency(line.selling_currency_code ?? "MMK") &&
                      (line.original_selling_price ?? 0) > 0
                    ? pricedAmount(
                        line.quantity_pairs,
                        line.unit,
                        line.original_selling_price ?? 0,
                        line.unit_conversions,
                      )
                    : 0;
              const distinctPriceKeys = new Set(
                allocs.map((a) =>
                  isForeignCurrency(a.selling_currency_code) &&
                  (a.original_selling_price ?? 0) > 0
                    ? `${a.selling_currency_code}:${a.original_selling_price}`
                    : `MMK:${a.selling_price ?? 0}`,
                ),
              );
              const hasMultiplePrices = distinctPriceKeys.size > 1;
              const shownPriceAlloc = hasMultiplePrices
                ? null
                : (allocs[0] ?? null);
              const selectedGroups = line.inventory_groups?.length
                ? line.inventory_groups
                : line.stock_code && line.product_group && line.product_group !== "other"
                  ? [GROUP_LABELS[line.product_group as keyof typeof GROUP_LABELS] ?? line.product_group]
                  : [];
              const isNew =
                isNewVoucher || line.voucher_line_id.startsWith("vl-new-");
              return (
                <Tr
                  key={row.baseLine.voucher_line_id}
                  ref={
                    index === groupedRows.length - 1 ? lastRowRef : undefined
                  }
                >
                  <Td className="!py-1 text-center font-mono text-[13px] text-text-muted">
                    {index + 1}
                  </Td>
                  <PopupCell
                    label={`Product ${index + 1}`}
                    popupClassName="w-[34rem]"
                    closeWhen={Boolean(productModal)}
                    readOnly={readOnly}
                    problem={
                      line.stock_code.trim() ||
                      !touched.has(line.voucher_line_id)
                        ? undefined
                        : "Choose a product."
                    }
                    display={
                      <ProductCell
                        stockCode={line.stock_code}
                        displayCode={line.display_stock_code}
                        groups={selectedGroups.map(
                          (group) =>
                            GROUP_LABELS[group as keyof typeof GROUP_LABELS] ??
                            group,
                        )}
                        description={line.description}
                      />
                    }
                  >
                    <ProductLinePopup
                      stockCode={line.stock_code}
                      displayCode={line.display_stock_code}
                      selectedGroups={selectedGroups}
                      description={line.description}
                      showSupplier={false}
                      onStockCodeChange={(code) => setStockCode(row, code)}
                      onGroupsChange={(inventory_groups) =>
                        patchGroupedProduct(row, {
                          inventory_groups,
                          product_groups: inventory_groups,
                          product_group:
                            inventory_groups[0] ?? line.product_group,
                        })
                      }
                      onAddProduct={(initialStockCode) =>
                        setProductModal({
                          mode: "add",
                          lineId: line.voucher_line_id,
                          initialStockCode,
                        })
                      }
                      onEditProduct={(code) =>
                        setProductModal({ mode: "edit", stockCode: code })
                      }
                    />
                  </PopupCell>
                  <PopupCell
                    label={`Customer for ${line.stock_code || "product"}`}
                    popupClassName="w-72"
                    readOnly={readOnly}
                    display={
                      allocs.length === 0 ? (
                        line.quantity_pairs > 0 ? (
                          <div className="flex items-center gap-1.5 text-xs">
                            <span className="select-text truncate font-medium text-text-muted">
                              ATS
                            </span>
                            <span className="select-text text-text-muted">-</span>
                            <span className="select-text whitespace-nowrap font-mono text-text-secondary">
                              {formatSets(
                                line.quantity_pairs,
                                line.unit_conversions,
                              )}
                            </span>
                          </div>
                        ) : (
                          <span className="inline-flex items-center rounded-md bg-bg-subtle px-2 py-0.5 text-xs text-text-muted">
                            ATS
                          </span>
                        )
                      ) : (
                        <div className="space-y-0.5 text-xs">
                          {allocs.map((a, idx) => (
                            <div
                              key={a.voucher_line_id ?? `c-${idx}`}
                              className="flex items-center gap-1.5"
                            >
                              <span className="select-text font-medium text-brand truncate">
                                {a.customer_name}
                              </span>
                              <span className="select-text text-text-muted">-</span>
                              <span className="select-text font-mono text-text-secondary whitespace-nowrap">
                                {formatSets(
                                  colorQtyPairs(
                                    a.color_breakdown,
                                    line.unit,
                                    line.unit_conversions,
                                  ),
                                  line.unit_conversions,
                                )}
                              </span>
                            </div>
                          ))}
                          {stockLeftPairs > 0 && (
                            <div className="flex items-center gap-1.5">
                              <span className="select-text truncate font-medium text-text-muted">
                                ATS
                              </span>
                              <span className="select-text text-text-muted">-</span>
                              <span className="select-text font-mono text-text-secondary whitespace-nowrap">
                                {formatSets(
                                  stockLeftPairs,
                                  line.unit_conversions,
                                )}
                              </span>
                            </div>
                          )}
                        </div>
                      )
                    }
                  >
                    {(close) => (
                      <div className="space-y-2.5 p-2">
                        {!isSplit ? (
                          <>
                            <div className="text-xs font-medium text-text-secondary">
                              Customer (leave blank for company stock)
                            </div>
                            <SuggestInput
                              bare
                              label="Customer"
                              noun="customer"
                              addLabel="Add customer"
                              suggestions={customerNames}
                              value={singleAlloc?.customer_name ?? ""}
                              onAddNew={async (name) => {
                                const added = await addCustomerName(name);
                                if (added) {
                                  const nextAlloc: CustomerAllocation = {
                                    voucher_line_id:
                                      singleAlloc?.voucher_line_id,
                                    customer_name: added,
                                    color_breakdown:
                                      singleAlloc?.color_breakdown ||
                                      line.color_breakdown,
                                    selling_currency_code:
                                      singleAlloc?.selling_currency_code ??
                                      (line.selling_currency_code === "THB"
                                        ? "THB"
                                        : "MMK"),
                                    selling_price:
                                      singleAlloc?.selling_price ??
                                      line.selling_price ??
                                      0,
                                    original_selling_price:
                                      singleAlloc?.original_selling_price ??
                                      line.original_selling_price ??
                                      null,
                                    selling_exchange_rate:
                                      singleAlloc?.selling_exchange_rate ??
                                      line.selling_exchange_rate ??
                                      null,
                                    delivered_quantity_pairs:
                                      singleAlloc?.delivered_quantity_pairs ??
                                      0,
                                    color_override:
                                      singleAlloc?.color_override ?? false,
                                  };
                                  replaceGroupedRow(row, {
                                    ...row,
                                    allocations: [nextAlloc],
                                  });
                                }
                              }}
                              onChange={(customer_name) => {
                                if (!customer_name.trim()) {
                                  replaceGroupedRow(row, {
                                    ...row,
                                    allocations: [],
                                  });
                                } else {
                                  const nextAlloc: CustomerAllocation = {
                                    voucher_line_id: singleAlloc?.voucher_line_id,
                                    customer_name,
                                    color_breakdown:
                                      singleAlloc?.color_breakdown ||
                                      line.color_breakdown,
                                    selling_currency_code:
                                      singleAlloc?.selling_currency_code ??
                                      (line.selling_currency_code === "THB"
                                        ? "THB"
                                        : "MMK"),
                                    selling_price:
                                      singleAlloc?.selling_price ??
                                      line.selling_price ??
                                      0,
                                    original_selling_price:
                                      singleAlloc?.original_selling_price ??
                                      line.original_selling_price ??
                                      null,
                                    selling_exchange_rate:
                                      singleAlloc?.selling_exchange_rate ??
                                      line.selling_exchange_rate ??
                                      null,
                                    delivered_quantity_pairs:
                                      singleAlloc?.delivered_quantity_pairs ?? 0,
                                    color_override:
                                      singleAlloc?.color_override ?? false,
                                  };
                                  replaceGroupedRow(row, {
                                    ...row,
                                    allocations: [nextAlloc],
                                  });
                                }
                              }}
                              placeholder="Company stock"
                            />
                            <div className="flex items-center gap-2 pt-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                className="flex-1"
                                onClick={() => {
                                  replaceGroupedRow(row, {
                                    ...row,
                                    allocations: [],
                                  });
                                  close();
                                }}
                              >
                                To stock
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="primary"
                                className="flex-1"
                                onClick={() => {
                                  close();
                                  setAllocModalRowKey(row.rowKey);
                                }}
                              >
                                Assign
                              </Button>
                            </div>
                          </>
                        ) : (
                          <>
                            <p className="text-xs text-text-secondary">
                              Split across {allocs.length} customers.
                            </p>
                            <Button
                              type="button"
                              size="sm"
                              className="w-full"
                              onClick={() => {
                                close();
                                setAllocModalRowKey(row.rowKey);
                              }}
                            >
                              Edit split
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </PopupCell>
                  <PopupCell
                    label={`Colors for ${line.stock_code || "product"}`}
                    readOnly={readOnly}
                    problem={
                      line.quantity_pairs > 0 ||
                      !touched.has(line.voucher_line_id)
                        ? undefined
                        : "Pick a color and enter how many."
                    }
                    display={
                      line.color_breakdown.trim() ? (
                        <ChipsWithTotal
                          breakdown={line.color_breakdown}
                          unit={line.unit}
                          totalPairs={line.quantity_pairs}
                          conversions={line.unit_conversions}
                        />
                      ) : (
                        <span className="text-text-muted">Choose colors</span>
                      )
                    }
                  >
                    {(close) =>
                      isSplit ? (
                        <div className="space-y-2 p-2 text-xs">
                          <p className="text-text-secondary">
                            Quantities follow customer &amp; stock allocations.
                          </p>
                          <Button
                            size="sm"
                            className="w-full"
                            onClick={() => {
                              close();
                              setAllocModalRowKey(row.rowKey);
                            }}
                          >
                            Edit split
                          </Button>
                        </div>
                      ) : (
                        <PresetColorPicker
                          value={line.color_breakdown}
                          unit={line.unit}
                          className="border-0 bg-transparent p-1.5"
                          onChange={(breakdown) => {
                            const pairs = colorQtyPairs(
                              breakdown,
                              line.unit,
                              line.unit_conversions,
                            );
                            if (allocs.length === 0) {
                              patchLine(line.voucher_line_id, {
                                color_breakdown: breakdown,
                                quantity_pairs: pairs,
                              });
                            } else {
                              replaceGroupedRow(row, {
                                ...row,
                                baseLine: {
                                  ...line,
                                  color_breakdown: breakdown,
                                  quantity_pairs: pairs,
                                },
                                allocations: [
                                  { ...allocs[0], color_breakdown: breakdown },
                                ],
                              });
                            }
                          }}
                        />
                      )
                    }
                  </PopupCell>
                  <PopupCell
                    label={`Buying price ${index + 1}`}
                    popupClassName="w-72"
                    className="text-right"
                    readOnly={readOnly}
                    display={
                      (line.buying_price ?? 0) > 0 ? (
                        <div className="leading-tight">
                          {isForeignCurrency(line.currency_code ?? "MMK") &&
                          (line.original_buying_price ?? 0) > 0 ? (
                            <>
                              <div className="font-mono text-[13px] font-semibold">
                                {formatBaht(line.original_buying_price ?? 0)}
                              </div>
                              <div className="font-mono text-[11px] text-text-muted">
                                {formatKyat(line.buying_price ?? 0)}
                              </div>
                            </>
                          ) : (
                            <div className="font-mono text-[13px] font-semibold">
                              {formatKyat(line.buying_price ?? 0)}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-text-muted">—</span>
                      )
                    }
                  >
                    {() => {
                      const buyCur =
                        line.currency_code === "THB" ? "THB" : "MMK";
                      const buyRate = line.exchange_rate ?? defaultRate;
                      return (
                        <div className="space-y-2.5 p-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-text-secondary">
                              Buying currency
                            </span>
                            <div className="inline-flex rounded-md border border-border p-0.5 text-xs">
                              {(["MMK", "THB"] as const).map((cur) => (
                                <button
                                  key={cur}
                                  type="button"
                                  onClick={() => {
                                    if (cur === "MMK") {
                                      patchGroupedProduct(row, {
                                        currency_code: "MMK",
                                        original_buying_price: null,
                                        exchange_rate: null,
                                      });
                                    } else {
                                      const orig =
                                        line.original_buying_price ?? 0;
                                      const rate = buyRate > 0 ? buyRate : 0;
                                      patchGroupedProduct(row, {
                                        currency_code: "THB",
                                        original_buying_price: orig,
                                        exchange_rate: rate,
                                        buying_price: previewKyatAmount(
                                          orig,
                                          rate,
                                        ),
                                      });
                                    }
                                  }}
                                  className={cn(
                                    "rounded px-2 py-0.5 font-medium transition-colors",
                                    buyCur === cur
                                      ? "bg-brand text-white"
                                      : "text-text-muted hover:text-text-primary",
                                  )}
                                >
                                  {cur}
                                </button>
                              ))}
                            </div>
                          </div>
                          {buyCur === "THB" ? (
                            <div className="grid grid-cols-2 items-end gap-2">
                              <div>
                                <Input
                                  type="number"
                                  min={0}
                                  step="any"
                                  size="sm"
                                  label={`Baht / ${line.unit}`}
                                  labelClassName="text-[11px] font-medium text-text-muted"
                                  value={line.original_buying_price ?? ""}
                                  onChange={(e) => {
                                    const orig = Number(e.target.value) || 0;
                                    const rate =
                                      line.exchange_rate ?? defaultRate;
                                    patchGroupedProduct(row, {
                                      currency_code: "THB",
                                      original_buying_price: orig,
                                      exchange_rate: rate,
                                      buying_price: previewKyatAmount(
                                        orig,
                                        rate,
                                      ),
                                    });
                                  }}
                                />
                              </div>
                              <RateField
                                value={buyRate || ""}
                                onChange={(rate) => {
                                  const orig = line.original_buying_price ?? 0;
                                  patchGroupedProduct(row, {
                                    currency_code: "THB",
                                    exchange_rate: rate,
                                    buying_price: previewKyatAmount(orig, rate),
                                  });
                                }}
                              />
                            </div>
                          ) : (
                            <div>
                              <label className="text-[11px] text-text-muted">
                                MMK / {line.unit}
                              </label>
                              <Input
                                type="number"
                                min={0}
                                step="any"
                                size="sm"
                                value={line.buying_price || ""}
                                onChange={(e) =>
                                  patchGroupedProduct(row, {
                                    currency_code: "MMK",
                                    buying_price: Number(e.target.value) || 0,
                                    original_buying_price: null,
                                    exchange_rate: null,
                                  })
                                }
                              />
                            </div>
                          )}
                          <div className="pt-1">
                            <span className="font-mono text-xs text-text-muted">
                              {formatKyat(line.buying_price ?? 0)} / {line.unit}
                            </span>
                          </div>
                        </div>
                      );
                    }}
                  </PopupCell>
                  <PopupCell
                    label={`Selling price ${index + 1}`}
                    popupClassName="w-72"
                    className="text-right"
                    readOnly={readOnly}
                    display={
                      hasMultiplePrices ? (
                        <span className="text-xs font-medium text-brand">
                          {distinctPriceKeys.size} prices
                        </span>
                      ) : (shownPriceAlloc?.selling_price ?? line.selling_price ?? 0) > 0 ? (
                        <div className="leading-tight">
                          {isForeignCurrency(
                            (shownPriceAlloc?.selling_currency_code ?? line.selling_currency_code) ?? "MMK",
                          ) &&
                          (shownPriceAlloc?.original_selling_price ?? line.original_selling_price ?? 0) > 0 ? (
                            <>
                              <div className="font-mono text-[13px] font-semibold">
                                {formatBaht(shownPriceAlloc?.original_selling_price ?? line.original_selling_price ?? 0)}
                              </div>
                              <div className="font-mono text-[11px] text-text-muted">
                                {formatKyat(shownPriceAlloc?.selling_price ?? line.selling_price ?? 0)}
                              </div>
                            </>
                          ) : (
                            <div className="font-mono text-[13px] font-semibold">
                              {formatKyat(shownPriceAlloc?.selling_price ?? line.selling_price ?? 0)}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-text-muted">—</span>
                      )
                    }
                  >
                    {(close) => {
                      if (hasMultiplePrices) {
                        return (
                          <div className="space-y-2 p-2 text-xs">
                            <p className="text-text-secondary">
                              Each customer has their own selling price.
                            </p>
                            <Button
                              size="sm"
                              className="w-full"
                              onClick={() => {
                                close();
                                setAllocModalRowKey(row.rowKey);
                              }}
                            >
                              Edit split
                            </Button>
                          </div>
                        );
                      }
                      const sellCur =
                        (shownPriceAlloc?.selling_currency_code ??
                          line.selling_currency_code) === "THB"
                          ? "THB"
                          : "MMK";
                      const sellOrig =
                        shownPriceAlloc?.original_selling_price ??
                        line.original_selling_price;
                      const sellKyat =
                        shownPriceAlloc?.selling_price ?? line.selling_price ?? 0;
                      const sellRate =
                        shownPriceAlloc?.selling_exchange_rate ??
                        line.selling_exchange_rate ??
                        defaultRate;
                      const patchSell = (
                        patch: Partial<SupplierVoucherLine>,
                      ): void => {
                        if (allocs.length > 0) {
                          patchGroupedProduct(row, patch);
                        } else {
                          patchLine(line.voucher_line_id, patch);
                        }
                      };
                      return (
                        <div className="space-y-2.5 p-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-text-secondary">
                              Selling currency
                            </span>
                            <div className="inline-flex rounded-md border border-border p-0.5 text-xs">
                              {(["MMK", "THB"] as const).map((cur) => (
                                <button
                                  key={cur}
                                  type="button"
                                  onClick={() => {
                                    if (cur === "MMK") {
                                      patchSell({
                                        selling_currency_code: "MMK",
                                        original_selling_price: null,
                                        selling_exchange_rate: null,
                                      });
                                    } else {
                                      const orig = sellOrig ?? 0;
                                      const rate = sellRate > 0 ? sellRate : 0;
                                      patchSell({
                                        selling_currency_code: "THB",
                                        original_selling_price: orig,
                                        selling_exchange_rate: rate,
                                        selling_price: previewKyatAmount(
                                          orig,
                                          rate,
                                        ),
                                      });
                                    }
                                  }}
                                  className={cn(
                                    "rounded px-2 py-0.5 font-medium transition-colors",
                                    sellCur === cur
                                      ? "bg-brand text-white"
                                      : "text-text-muted hover:text-text-primary",
                                  )}
                                >
                                  {cur}
                                </button>
                              ))}
                            </div>
                          </div>
                          {sellCur === "THB" ? (
                            <div className="grid grid-cols-2 items-end gap-2">
                              <div>
                                <Input
                                  type="number"
                                  min={0}
                                  step="any"
                                  size="sm"
                                  label={`Baht / ${line.unit}`}
                                  labelClassName="text-[11px] font-medium text-text-muted"
                                  value={sellOrig ?? ""}
                                  onChange={(e) => {
                                    const orig = Number(e.target.value) || 0;
                                    const rate = sellRate;
                                    patchSell({
                                      selling_currency_code: "THB",
                                      original_selling_price: orig,
                                      selling_exchange_rate: rate,
                                      selling_price: previewKyatAmount(
                                        orig,
                                        rate,
                                      ),
                                    });
                                  }}
                                />
                              </div>
                              <RateField
                                value={sellRate || ""}
                                onChange={(rate) => {
                                  const orig = sellOrig ?? 0;
                                  patchSell({
                                    selling_currency_code: "THB",
                                    selling_exchange_rate: rate,
                                    selling_price: previewKyatAmount(
                                      orig,
                                      rate,
                                    ),
                                  });
                                }}
                              />
                            </div>
                          ) : (
                            <div>
                              <label className="text-[11px] text-text-muted">
                                MMK / {line.unit}
                              </label>
                              <Input
                                type="number"
                                min={0}
                                step="any"
                                size="sm"
                                value={sellKyat || ""}
                                onChange={(e) =>
                                  patchSell({
                                    selling_currency_code: "MMK",
                                    selling_price: Number(e.target.value) || 0,
                                    original_selling_price: null,
                                    selling_exchange_rate: null,
                                  })
                                }
                              />
                            </div>
                          )}
                          <div className="pt-1">
                            <span className="font-mono text-xs text-text-muted">
                              {formatKyat(sellKyat)} / {line.unit}
                            </span>
                          </div>
                        </div>
                      );
                    }}
                  </PopupCell>
                  <Td className="text-right font-mono text-[13px] font-semibold whitespace-nowrap">
                    <div className="leading-tight">
                      {lineBahtTotal(line) !== null ? (
                        <>
                          <div>{formatBaht(lineBahtTotal(line) ?? 0)}</div>
                          <div className="text-[11px] font-normal text-text-muted">
                            {formatKyat(lineTotal)}
                          </div>
                        </>
                      ) : (
                        <div>{formatKyat(lineTotal)}</div>
                      )}
                    </div>
                  </Td>
                  <Td className="text-right font-mono text-[13px] font-semibold whitespace-nowrap">
                    {totalSellAmount > 0 ? (
                      <div className="leading-tight">
                        {totalSellBaht > 0 ? (
                          <>
                            <div>{formatBaht(totalSellBaht)}</div>
                            <div className="text-[11px] font-normal text-text-muted">
                              {formatKyat(totalSellAmount)}
                            </div>
                          </>
                        ) : (
                          <div>{formatKyat(totalSellAmount)}</div>
                        )}
                      </div>
                    ) : (
                      <span className="font-normal text-text-muted">—</span>
                    )}
                  </Td>
                  {!readOnly && (
                    <Td className="!p-0 text-center align-middle whitespace-nowrap">
                      {!isNew && renderRelated?.(line)}
                      <IconButton
                        label="Remove product"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const ids = rowLineIds(row);
                          if (isNew) {
                            setDraft((current) =>
                              current.filter(
                                (entry) => !ids.has(entry.voucher_line_id),
                              ),
                            );
                          } else {
                            onRemoveLines(ids);
                          }
                        }}
                        className="text-text-muted hover:bg-error-subtle hover:text-error"
                      >
                        <TrashIcon className="h-4 w-4" />
                      </IconButton>
                    </Td>
                  )}
                </Tr>
              );
            })}
            {visible.length === 0 && (
                <Tr>
                  <Td
                    colSpan={readOnly ? 8 : 9}
                    className="py-8 text-center text-[13px] text-text-muted"
                  >
                    {readOnly ? "No products." : "No products yet. Press Add product."}
                  </Td>
                </Tr>
              )}
              {(() => {
                const hasSummaryBlock =
                  discountKyat > 0 ||
                  discountBaht > 0 ||
                  (readOnly && noteDraft.trim().length > 0) ||
                  (!readOnly &&
                    (onDiscountChange || shownDiscount) &&
                    visible.length > 0);
                return (
                  <>
                    <Tr className="border-t-2 border-border-strong">
                      <td
                        colSpan={6}
                        rowSpan={hasSummaryBlock ? 5 : 3}
                        className="bg-bg-subtle/70 align-top p-3"
                      >
                        <div className="space-y-3">
                          {(!readOnly || noteDraft.trim().length > 0) && (
                            <div className="space-y-1">
                              <div className="inline-flex items-center text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                                Note {!readOnly && <EditMark />}
                              </div>
                              {readOnly ? (
                                <div className="text-[13px] text-text-primary">
                                  {noteDraft.trim() || "—"}
                                </div>
                              ) : (
                                <Input
                                  value={noteDraft}
                                  onChange={(event) => {
                                    const next = event.target.value;
                                    setNoteDraft(next);
                                    onNoteChange?.(next);
                                  }}
                                  maxLength={1000}
                                  placeholder="Add a note for this voucher"
                                  aria-label="Voucher note"
                                  size="sm"
                                  className="h-12 w-full border-border/60 bg-bg-base text-[13px] text-text-primary placeholder:text-text-muted"
                                />
                              )}
                            </div>
                          )}
                          {onOpenPhotos && (!readOnly || voucherPhotoCount > 0 || voucherPhotoUrls.length > 0) && (() => {
                            const rawUrls =
                              voucherPhotoUrls.length > 0
                                ? voucherPhotoUrls
                                : voucherCoverUrl
                                  ? [voucherCoverUrl]
                                  : [];
                            const totalPhotos = Math.max(voucherPhotoCount, rawUrls.length);
                            return (
                              <div className="space-y-2">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                                  Voucher photos
                                </div>
                                {onAddPhotos && (
                                  <input
                                    ref={photoInputRef}
                                    type="file"
                                    accept="image/*"
                                    multiple
                                    className="hidden"
                                    onChange={(e) => {
                                      const files = Array.from(e.target.files ?? []);
                                      if (files.length > 0) {
                                        void onAddPhotos(files);
                                      }
                                      e.target.value = "";
                                    }}
                                  />
                                )}
                                <div className="flex flex-wrap items-center gap-2.5">
                                  {rawUrls.map((rawUrl, idx) => {
                                    const src = getProductImageUrl(rawUrl) ?? rawUrl;
                                    return (
                                      <div
                                        key={`${rawUrl}-${idx}`}
                                        className="group relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-border bg-bg-base shadow-2xs transition hover:border-brand"
                                      >
                                        <button
                                          type="button"
                                          onClick={() => onOpenPhotos(idx)}
                                          className="h-full w-full cursor-pointer"
                                          title="View voucher photos"
                                        >
                                          <img
                                            src={src}
                                            alt={`Voucher photo ${idx + 1}`}
                                            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                                          />
                                          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100">
                                            <EyeIcon className="h-5 w-5 text-white drop-shadow-sm" />
                                          </div>
                                        </button>
                                        {!readOnly && onDeletePhoto && (
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              void onDeletePhoto(rawUrl);
                                            }}
                                            className="absolute top-1 right-1 z-10 cursor-pointer rounded-full bg-error/90 p-1 text-white opacity-100 shadow-xs transition-all hover:bg-error sm:opacity-0 sm:group-hover:opacity-100"
                                            title="Delete photo"
                                          >
                                            <TrashIcon className="h-3 w-3" />
                                          </button>
                                        )}
                                      </div>
                                    );
                                  })}
                                  {!readOnly && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (onAddPhotos) {
                                          photoInputRef.current?.click();
                                        } else {
                                          onOpenPhotos();
                                        }
                                      }}
                                      className="flex h-20 w-20 shrink-0 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-brand/40 bg-brand-subtle/25 text-brand shadow-2xs transition-all hover:border-brand hover:bg-brand-subtle/50"
                                    >
                                      <PlusIcon className="mb-0.5 h-5 w-5" />
                                      <span className="text-[10px] font-semibold">
                                        Add photo
                                      </span>
                                    </button>
                                  )}
                                </div>
                                {totalPhotos > 0 && (
                                  <p className="text-[11px] text-text-muted">
                                    {totalPhotos}{" "}
                                    {totalPhotos === 1 ? "photo" : "photos"}{" "}
                                    attached.
                                  </p>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </td>
                      <Td className="!py-2 border-l border-border bg-bg-base text-xs font-medium text-text-secondary">
                        Total Qty
                      </Td>
                      <Td
                        colSpan={readOnly ? 1 : 2}
                        className="!py-2 bg-bg-base text-right font-mono text-[13px] font-semibold text-text-primary tabular-nums"
                      >
                        {formatTotalSets(totalPairs)}
                      </Td>
                    </Tr>
                    {hasSummaryBlock && (
                      <>
                        <Tr>
                          <Td className="!py-2 border-t border-l border-border/70 bg-bg-base text-xs font-medium text-text-secondary">
                            Buy total
                          </Td>
                          <Td
                            colSpan={readOnly ? 1 : 2}
                            className="!py-2 border-t border-border/70 bg-bg-base text-right font-mono text-[13px] font-medium text-text-primary"
                          >
                            {bahtBefore.baht > 0 ? (
                              <>
                                <div>{formatBaht(bahtBefore.baht)}</div>
                                <div className="text-[11px] font-normal text-text-muted">
                                  {formatKyat(totalAmount)}
                                </div>
                              </>
                            ) : (
                              <div>{formatKyat(totalAmount)}</div>
                            )}
                          </Td>
                        </Tr>
                  <Tr
                    onBlurCapture={(event) => {
                      if (
                        !readOnly &&
                        !event.currentTarget.contains(
                          event.relatedTarget as Node | null,
                        )
                      ) {
                        handOverDiscount();
                      }
                    }}
                  >
                    <Td className="!py-2 border-t border-l border-border/70 bg-bg-base text-xs font-medium text-text-secondary">
                      <span className="inline-flex items-center">
                        Supplier discount {!readOnly && <EditMark />}
                      </span>
                    </Td>
                    {!readOnly && shownDiscount ? (
                      <PopupCell
                        label="Supplier discount"
                        align="right"
                        colSpan={2}
                        popupClassName="w-72"
                        className="border-t border-border/70 bg-bg-base"
                        onPopupClose={handOverDiscount}
                        display={
                          discountBaht > 0 ? (
                            <div className="font-mono text-[13px] font-medium text-text-primary">
                              <div>− {formatBaht(discountBaht)}</div>
                              {discountKyat > 0 && (
                                <div className="text-[11px] font-normal text-text-muted">
                                  − {formatKyat(discountKyat)}
                                </div>
                              )}
                            </div>
                          ) : discountKyat > 0 ? (
                            <span className="font-mono text-[13px] font-medium text-text-primary">
                              − {formatKyat(discountKyat)}
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded border border-dashed border-border/80 bg-bg-base/70 px-2 py-0.5 text-xs text-text-muted">
                              None
                            </span>
                          )
                        }
                      >
                      {() => (
                        <div className="space-y-2.5 p-2">
                          <div className="inline-flex rounded-md border border-border p-0.5 text-xs">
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
                                onClick={() =>
                                  setDiscountDraft({
                                    kind: k.id,
                                    value:
                                      k.id === "none"
                                        ? 0
                                        : shownDiscount.value,
                                    rate:
                                      k.id === "baht"
                                        ? (shownDiscount.rate ?? defaultRate)
                                        : null,
                                  })
                                }
                                className={cn(
                                  "rounded px-2 py-0.5 font-medium",
                                  shownDiscount.kind === k.id
                                    ? "bg-brand text-white"
                                    : "text-text-muted hover:text-text-primary",
                                )}
                              >
                                {k.label}
                              </button>
                            ))}
                          </div>
                          {shownDiscount.kind !== "none" && (
                            <div className="grid grid-cols-2 items-end gap-2">
                              <Input
                                type="number"
                                min={0}
                                step="any"
                                size="sm"
                                label={
                                  shownDiscount.kind === "baht"
                                    ? "THB"
                                    : shownDiscount.kind === "percent"
                                      ? "Percent (%)"
                                      : "Amount (MMK)"
                                }
                                labelClassName="text-[11px] font-medium text-text-muted"
                                value={shownDiscount.value || ""}
                                placeholder="Value"
                                onChange={(e) =>
                                  setDiscountDraft({
                                    ...shownDiscount,
                                    value: Number(e.target.value) || 0,
                                  })
                                }
                              />
                              {shownDiscount.kind === "baht" && (
                                <RateField
                                  value={shownDiscount.rate ?? defaultRate ?? ""}
                                  onChange={(rate) =>
                                    setDiscountDraft({
                                      ...shownDiscount,
                                      rate,
                                    })
                                  }
                                />
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </PopupCell>
                  ) : (
                    <Td
                      colSpan={readOnly ? 1 : 2}
                      className="!py-2 border-t border-border/70 bg-bg-base text-right font-mono text-[13px] font-medium text-text-primary"
                    >
                      {discountBaht > 0 ? (
                        <>
                          <div>− {formatBaht(discountBaht)}</div>
                          {discountKyat > 0 && (
                            <div className="text-[11px] font-normal text-text-muted">
                              − {formatKyat(discountKyat)}
                            </div>
                          )}
                        </>
                      ) : discountKyat > 0 ? (
                        `− ${formatKyat(discountKyat)}`
                      ) : (
                        "—"
                      )}
                    </Td>
                  )}
                    </Tr>
                      </>
                    )}
                    <Tr className="font-semibold">
                      <Td className="!py-2.5 border-t border-l border-border bg-brand-subtle text-xs font-bold text-text-primary">
                        Total
                      </Td>
                      <Td
                        colSpan={readOnly ? 1 : 2}
                        className="!py-2.5 border-t border-border bg-brand-subtle text-right font-mono text-sm font-bold text-brand"
                        title={
                          bahtAfter.kyatDiscountNotInBaht > 0
                            ? "The discount is in MMK, so it is not taken off the THB total."
                            : undefined
                        }
                      >
                        {bahtAfter.baht > 0 ? (
                          <>
                            <div>{formatBaht(bahtAfter.baht)}</div>
                            <div className="text-[11px] font-normal text-text-muted">
                              {formatKyat(totalAmount - discountKyat)}
                            </div>
                          </>
                        ) : (
                          <div>{formatKyat(totalAmount - discountKyat)}</div>
                        )}
                      </Td>
                    </Tr>
                    <Tr>
                      <Td className="!py-2 border-t border-l border-border/70 bg-bg-base text-xs font-medium text-text-secondary">
                        Sell total
                      </Td>
                      <Td
                        colSpan={readOnly ? 1 : 2}
                        className="!py-2 border-t border-border/70 bg-bg-base text-right font-mono text-[13px] font-semibold text-text-primary"
                      >
                        {totalVoucherSell > 0 ? (
                          totalVoucherSellBaht > 0 ? (
                            <>
                              <div>{formatBaht(totalVoucherSellBaht)}</div>
                              <div className="text-[11px] font-normal text-text-muted">
                                {formatKyat(totalVoucherSell)}
                              </div>
                            </>
                          ) : (
                            <div>{formatKyat(totalVoucherSell)}</div>
                          )
                        ) : (
                          <span className="font-normal text-text-muted">—</span>
                        )}
                      </Td>
                    </Tr>
                  </>
                );
              })()}
            {bahtAfter.kyatDiscountNotInBaht > 0 && (
              <Tr className="bg-brand-subtle">
                <Td colSpan={readOnly ? 8 : 9} className="!py-1.5 text-right text-xs text-text-muted">
                  The discount is in MMK, so it is not taken off the THB total.
                </Td>
              </Tr>
            )}
          </Tbody>
        </TableContainer>
      </div>
      {productModal && (
        <QuickEditProductModal
          key={
            productModal.mode === "edit"
              ? `edit:${productModal.stockCode}`
              : `add:${productModal.lineId}`
          }
          mode={productModal.mode}
          stockCode={
            productModal.mode === "edit" ? productModal.stockCode : ""
          }
          initialStockCode={
            productModal.mode === "add" ? productModal.initialStockCode : ""
          }
          onCreated={(createdCode) => {
            if (productModal.mode !== "add") return;
            const target = groupedRows.find(
              (row) => rowLineIds(row).has(productModal.lineId),
            );
            if (target) setStockCode(target, createdCode);
          }}
          onClose={() => setProductModal(null)}
        />
      )}
      {duplicateKeys.size > 0 && (
        <p role="alert" className="px-3 py-1.5 text-xs font-medium text-error sm:px-4">
          Each stock code can only appear once per customer on a voucher.
        </p>
      )}
      {allocModalRow && (
        <CustomerAllocationModal
          open={Boolean(allocModalRow)}
          onClose={() => setAllocModalRowKey(null)}
          row={allocModalRow}
          customerNames={customerNames}
          todayRate={defaultRate}
          onSave={({ allocations, totalBreakdown, totalPairs }) =>
            replaceGroupedRow(allocModalRow, {
              ...allocModalRow,
              baseLine: {
                ...allocModalRow.baseLine,
                color_breakdown: totalBreakdown,
                quantity_pairs: totalPairs,
              },
              allocations,
            })
          }
        />
      )}
    </div>
  );
}
