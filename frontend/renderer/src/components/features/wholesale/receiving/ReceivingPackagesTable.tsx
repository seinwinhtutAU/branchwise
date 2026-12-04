import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  EDITABLE_COLUMN_HINT,
  EditMark,
} from "@renderer/components/features/wholesale/shared/ui";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { IconButton } from "@renderer/components/ui/IconButton";
import { Input } from "@renderer/components/ui/Input";
import {
  PackageIcon,
  PlusIcon,
  TrashIcon,
  WarningIcon,
} from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import {
  FloatingLayer,
  SuggestInput,
  type SuggestionEntry,
} from "@renderer/components/features/wholesale/shared/ui";
import { CELL, CELL_TD } from "./cellStyles";
import { PopupCell } from "./PopupCell";
import { ProductThumbnail } from "../shared/ProductThumbnail";
import { ProductCodeLabel } from "../shared/ProductCodeLabel";
import { ProductCell } from "../shared/ProductCell";
import { GROUP_LABELS } from "@renderer/components/features/wholesale/shared/products";
import { ChipsWithTotal } from "@renderer/components/features/wholesale/shared/ChipsWithTotal";
import { PresetColorPicker } from "@renderer/components/features/wholesale/orders/PresetColorPicker";
import type { Unit } from "@renderer/components/features/wholesale/shared/units";
import {
  packageHasProducts,
  packagePairs,
  type Receiving,
  type ReceivingPackage,
} from "@renderer/components/features/wholesale/receiving/receivings";
import { type PendingNeedProduct } from "./receivingsApi";
import {
  formatSets,
  formatTotalSets,
} from "@renderer/components/features/wholesale/shared/units";
import {
  STOCK_CODES,
  canonicalStockCode,
  useProducts,
} from "@renderer/components/features/wholesale/masterData/masterData";
import { colorQtyProblem } from "@renderer/components/features/wholesale/shared/shared";
import {
  formatStoredQuantity,
  receivedColorProblem,
  receivedColorQuantityProblem,
  remainingColorPairs,
  receivedStockCodeProblem,
  type VoucherExpectations,
} from "./voucherCheckUtils";

const CELL_ERR = "[outline:2px_solid_var(--color-error)] [outline-offset:-2px]";

/** Colour cell: shows the colour chips; clicking opens a small picker just under the cell. */
function ColorCell({
  label,
  value,
  unit,
  problem,
  allowed,
  remaining,
  remainingLabel,
  blockedText,
  onChange,
}: {
  label: string;
  value: string;
  unit: Unit;
  problem?: string;
  /** Only these colours can be chosen (the ones this product has on the voucher). */
  allowed?: Record<string, number>;
  /** Pairs of each colour still to count on the voucher, shown above the colour choices. */
  remaining?: Record<string, number>;
  /** Optional custom heading for the remaining chips section. */
  remainingLabel?: string;
  /** When set, the cell says this instead of opening (no product chosen yet). */
  blockedText?: string;
  onChange: (breakdown: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const cellRef = useRef<HTMLTableCellElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent): void {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (cellRef.current?.contains(target) || popRef.current?.contains(target))
        return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent): void {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <td
      ref={cellRef}
      className={cn(
        "h-px border-b border-r border-border p-0 align-top text-[13px] text-text-primary",
        "focus-within:[outline:2px_solid_var(--color-brand)] focus-within:[outline-offset:-2px]",
        open && "[outline:2px_solid_var(--color-brand)] [outline-offset:-2px]",
        problem &&
          !open &&
          "[outline:2px_solid_var(--color-error)] [outline-offset:-2px]",
      )}
      title={problem}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => !blockedText && setOpen((current) => !current)}
        className="flex h-full min-h-7 w-full items-center px-2.5 py-1 text-left focus:outline-none"
      >
        {value.trim() ? (
          <ChipsWithTotal breakdown={value} unit={unit} />
        ) : (
          <span className="text-[13px] text-text-muted">
            {blockedText ?? "Choose colors"}
          </span>
        )}
      </button>
      {open && (
        <FloatingLayer
          anchorRef={cellRef}
          className="w-[26rem] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-border bg-bg-base p-1.5 shadow-xl animate-fade-in"
        >
          <div ref={popRef}>
            <PresetColorPicker
              value={value}
              unit="set"
              allowed={allowed}
              remaining={remaining}
              remainingLabel={remainingLabel}
              className="border-0 bg-transparent p-1.5"
              onChange={onChange}
            />
            {problem && (
              <p className="px-1.5 pb-1.5 text-xs font-medium text-error">
                {problem}
              </p>
            )}
          </div>
        </FloatingLayer>
      )}
    </td>
  );
}

export interface VoucherProduct {
  stock_code: string;
  display_stock_code?: string;
  description: string;
  product_group: string;
}

/** Stock code cell for a receiving that belongs to a voucher: the voucher's own products are
 *  listed to pick from, but any code can be typed (a supplier can send something else), and a
 *  code that is not on the voucher is flagged rather than blocked. */
function CodeCell({
  label,
  value,
  products,
  problem,
  onPick,
}: {
  label: string;
  value: string;
  products: VoucherProduct[];
  problem?: string;
  onPick: (code: string) => void;
}): React.JSX.Element {
  const uniqueProducts = useMemo(() => {
    const seen = new Map<string, VoucherProduct>();
    for (const entry of products) {
      const key = canonicalStockCode(entry.stock_code).trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.set(key, entry);
    }
    return Array.from(seen.values());
  }, [products]);
  const selectedKey = canonicalStockCode(value).trim().toLowerCase();
  const current = uniqueProducts.find(
    (entry) =>
      canonicalStockCode(entry.stock_code).trim().toLowerCase() === selectedKey,
  );
  return (
    <PopupCell
      label={label}
      problem={problem}
      popupClassName="w-[22rem]"
      display={
        <ProductCell
          stockCode={value}
          displayCode={current?.display_stock_code}
          description={current?.description}
        />
      }
    >
      {(close) => (
        <div className="flex flex-col gap-2 p-1">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-text-muted">
              Type a stock code:
            </label>
            <SuggestInput
              label="Stock code"
              placeholder="e.g. A1001"
              suggestions={STOCK_CODES}
              bare
              value={value}
              onChange={onPick}
            />
            {problem && (
              <p className="mt-1.5 text-xs font-medium text-error">{problem}</p>
            )}
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-text-muted">
              On this voucher:
            </label>
            <ul className="flex flex-col gap-0.5">
              {uniqueProducts.map((entry) => {
                const entryKey = canonicalStockCode(entry.stock_code)
                  .trim()
                  .toLowerCase();
                return (
                  <li key={entryKey}>
                    <button
                      type="button"
                      onClick={() => {
                        onPick(entry.stock_code);
                        close();
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-bg-raised",
                        entryKey === selectedKey &&
                          "bg-brand-subtle text-brand",
                      )}
                    >
                      <ProductThumbnail
                        stockCode={entry.stock_code}
                        size="xs"
                        clickable={false}
                      />
                      <ProductCodeLabel
                        stockCode={entry.stock_code}
                        displayCode={entry.display_stock_code}
                      />
                      <span className="truncate text-text-muted">
                        {entry.description}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </PopupCell>
  );
}

/** Rich product selector popup for Standalone Receiving: matches Voucher's Product cell
 *  and shows remaining needed quantities directly in both the search dropdown and quick-pick list. */
function StandaloneCodeCell({
  label,
  value,
  pendingNeeds,
  problem,
  onPick,
}: {
  label: string;
  value: string;
  pendingNeeds: PendingNeedProduct[];
  problem?: string;
  onPick: (code: string) => void;
}): React.JSX.Element {
  const catalogProducts = useProducts();

  const { pendingByCode, catalogByCode, pendingItems } = useMemo(() => {
    const pMap = new Map<string, PendingNeedProduct>();
    for (const p of pendingNeeds) {
      const k = canonicalStockCode(p.stock_code).trim().toLowerCase();
      if (k) pMap.set(k, p);
    }
    const cMap = new Map<string, (typeof catalogProducts)[number]>();
    for (const c of catalogProducts) {
      const k = canonicalStockCode(c.stock_code).trim().toLowerCase();
      if (k && !cMap.has(k)) cMap.set(k, c);
    }
    return {
      pendingByCode: pMap,
      catalogByCode: cMap,
      pendingItems: pendingNeeds.filter((p) => p.remaining_pairs > 0),
    };
  }, [pendingNeeds, catalogProducts]);

  const selectedKey = canonicalStockCode(value).trim().toLowerCase();
  const matchedPending = pendingByCode.get(selectedKey);
  const matchedCatalog = catalogByCode.get(selectedKey);
  const displayGroups = (
    matchedCatalog?.product_groups ??
    (matchedPending?.product_group ? [matchedPending.product_group] : [])
  ).map((g) => GROUP_LABELS[g as keyof typeof GROUP_LABELS] ?? g);

  return (
    <PopupCell
      label={label}
      problem={problem}
      popupClassName="w-[26rem]"
      display={
        <ProductCell
          stockCode={value}
          displayCode={
            matchedPending?.display_stock_code ?? matchedCatalog?.stock_code
          }
          groups={displayGroups}
          description={
            matchedCatalog?.description ?? matchedPending?.description ?? ""
          }
        />
      }
    >
      {(close) => {
        const dropdownSuggestions: SuggestionEntry[] = [];
        const seenCodes = new Set<string>();

        for (const entry of pendingItems) {
          const upper = entry.stock_code.trim().toUpperCase();
          if (!upper || seenCodes.has(upper)) continue;
          seenCodes.add(upper);
          dropdownSuggestions.push({
            value: upper,
            searchText: `${upper} ${entry.display_stock_code} ${entry.description}`,
            badge: `Need ${formatSets(entry.remaining_pairs, entry.unit_conversions)}`,
            onSelect: () => {
              onPick(entry.stock_code);
              close();
            },
            label: (
              <span className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 font-mono font-semibold text-text-primary">
                  {upper}
                </span>
                {entry.description && (
                  <span className="truncate text-xs text-text-muted">
                    {entry.description}
                  </span>
                )}
              </span>
            ),
          });
        }

        for (const cat of catalogProducts) {
          const upper = cat.stock_code.trim().toUpperCase();
          if (!upper || seenCodes.has(upper)) continue;
          seenCodes.add(upper);
          dropdownSuggestions.push({
            value: upper,
            searchText: [
              upper,
              ...(cat.stock_aliases ?? []),
              cat.description ?? "",
            ]
              .filter(Boolean)
              .join(" "),
            onSelect: () => {
              onPick(cat.stock_code);
              close();
            },
            label: (
              <span className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 font-mono font-semibold text-text-primary">
                  {upper}
                </span>
                {cat.description && (
                  <span className="truncate text-xs text-text-muted">
                    {cat.description}
                  </span>
                )}
              </span>
            ),
          });
        }

        return (
          <div className="flex flex-col gap-3 p-1">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-text-muted">
                Search or enter stock code:
              </label>
              <SuggestInput
                label="Stock code"
                placeholder="Search code or description..."
                suggestions={dropdownSuggestions}
                bare
                value={value}
                onChange={onPick}
                popupListClassName="max-h-52"
              />
            </div>

            {pendingItems.length > 0 && (
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-text-muted">
                  <span>Still needed</span>
                  <span>{pendingItems.length} products</span>
                </div>
                <ul className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                  {pendingItems.map((entry) => {
                    const entryKey = canonicalStockCode(entry.stock_code)
                      .trim()
                      .toLowerCase();
                    const isSelected = entryKey === selectedKey;
                    return (
                      <li key={entryKey}>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            onPick(entry.stock_code);
                            close();
                          }}
                          className={cn(
                            "h-auto w-full justify-between gap-2 px-2.5 py-1.5 text-left text-[13px] font-normal",
                            isSelected && "bg-brand-subtle text-brand",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <ProductThumbnail
                              stockCode={entry.stock_code}
                              size="xs"
                              clickable={false}
                            />
                            <ProductCodeLabel
                              stockCode={entry.stock_code}
                              displayCode={entry.display_stock_code}
                            />
                            <span className="truncate text-xs text-text-muted">
                              {entry.description}
                            </span>
                          </span>
                          <span className="shrink-0 rounded bg-brand-subtle px-1.5 py-0.5 font-mono text-[11px] font-semibold text-brand">
                            {formatSets(
                              entry.remaining_pairs,
                              entry.unit_conversions,
                            )}
                          </span>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        );
      }}
    </PopupCell>
  );
}

/** Package picker beside one editable package keeps larger receivings easy to navigate. */
export function ReceivingPackagesTable({
  receiving,
  checkedReceiving,
  expected,
  expectedPairs,
  allProblems,
  packageSearch,
  setPackageSearch,
  filteredPackagesWithIndex,
  counted,
  addItem,
  removeItem,
  setStockCode,
  setColorQty,
  onAddPackage,
  onDeletePackage,
  packageBusy = false,
  products,
  pendingNeeds = [],
  contained = false,
  standalone = false,
  focusPackage = null,
}: {
  receiving: Receiving;
  /** The same receiving plus whatever was counted for the voucher elsewhere, for the colour checks. */
  checkedReceiving: Receiving;
  expected: VoucherExpectations;
  /** The voucher's own products, listed in the code picker. A product on the voucher is limited
   *  to its colours; any other code can be typed and takes any colour. */
  products?: VoucherProduct[];
  /** What the voucher says should arrive, in pairs. */
  expectedPairs: number;
  allProblems: string[];
  packageSearch: string;
  setPackageSearch: (query: string) => void;
  filteredPackagesWithIndex: { pkg: ReceivingPackage; originalIndex: number }[];
  /** Pairs counted so far across all packages. */
  counted: number;
  addItem: (packageIndex: number) => void;
  removeItem: (packageIndex: number, itemIndex: number) => void;
  setStockCode: (
    packageIndex: number,
    itemIndex: number,
    stockCode: string,
  ) => void;
  setColorQty: (
    packageIndex: number,
    itemIndex: number,
    colorBreakdown: string,
  ) => void;
  /** Adds an empty package at the end; gives back the new package's id so it can be opened. */
  onAddPackage?: () => Promise<string | undefined>;
  /** Deletes any chosen package after user confirmation, allowing down to 0 packages. */
  onDeletePackage?: (packageId: string) => Promise<void>;
  /** A package is being added or removed. */
  packageBusy?: boolean;
  /** Render inside a bounded section card instead of bleeding full-bleed to page edges. */
  contained?: boolean;
  /** Standalone Gate Receiving mode: hides voucher mismatch rules and expected denominator. */
  standalone?: boolean;
  /** Remaining needed products across open supplier vouchers (shown in standalone product popup & dropdown). */
  pendingNeeds?: PendingNeedProduct[];
  /** Optional target package number to focus when deep-linking from a voucher. */
  focusPackage?: { packageNo: number; nonce: number } | null;
}): React.JSX.Element {
  const [selectedPackageId, setSelectedPackageId] = useState<string | null>(
    receiving.packages[0]?.package_id ?? null,
  );
  const [problemsExpanded, setProblemsExpanded] = useState(false);
  const [packageToDelete, setPackageToDelete] =
    useState<ReceivingPackage | null>(null);
  const shouldScrollRef = useRef(false);
  const lastItemRef = useRef<HTMLTableRowElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  const selectedReceivingRef = useRef(receiving.receiving_id);
  const appliedFocusRef = useRef<string | null>(null);

  useEffect(() => {
    const receivingChanged =
      selectedReceivingRef.current !== receiving.receiving_id;
    if (receivingChanged) {
      selectedReceivingRef.current = receiving.receiving_id;
      appliedFocusRef.current = null;
    }
    const focusKey = focusPackage?.packageNo
      ? `${receiving.receiving_id}:${focusPackage.packageNo}:${focusPackage.nonce}`
      : null;
    if (focusKey && focusKey !== appliedFocusRef.current) {
      const match = receiving.packages.find(
        (pkg) => pkg.package_no === focusPackage?.packageNo,
      );
      if (match) {
        appliedFocusRef.current = focusKey;
        setSelectedPackageId(match.package_id);
        return;
      }
    }
    setSelectedPackageId((current) => {
      if (
        !receivingChanged &&
        receiving.packages.some((pkg) => pkg.package_id === current)
      )
        return current;
      return receiving.packages[0]?.package_id ?? null;
    });
  }, [
    receiving.receiving_id,
    focusPackage?.nonce,
    focusPackage?.packageNo,
    receiving.packages,
  ]);

  const selectedEntry =
    filteredPackagesWithIndex.find(
      ({ pkg }) => pkg.package_id === selectedPackageId,
    ) ?? filteredPackagesWithIndex[0];
  const activePackage = selectedEntry?.pkg;
  const activeIndex = selectedEntry?.originalIndex ?? -1;

  useEffect(() => {
    if (shouldScrollRef.current) {
      shouldScrollRef.current = false;
      if (tableScrollRef.current) {
        tableScrollRef.current.scrollTop = tableScrollRef.current.scrollHeight;
      }
      if (lastItemRef.current) {
        lastItemRef.current.scrollIntoView({
          behavior: "smooth",
          block: "end",
        });
        const trigger =
          lastItemRef.current.querySelector<HTMLButtonElement>("button");
        trigger?.focus({ preventScroll: true });
      }
    }
  }, [activePackage?.items.length]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {!standalone && allProblems.length > 0 && (
        <div className="rounded-lg border border-warning/40 bg-warning-subtle/60 px-4 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[13px] font-bold text-error">
              <WarningIcon className="h-3.5 w-3.5" />
              Does not match the voucher ({allProblems.length})
            </span>
            {allProblems.length > 3 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setProblemsExpanded((open) => !open)}
                className="h-6 px-2 text-xs font-medium text-text-secondary"
              >
                {problemsExpanded
                  ? "Show less"
                  : `Show all (${allProblems.length})`}
              </Button>
            )}
          </div>
          <ul className="mt-1 grid max-h-24 gap-x-6 gap-y-0.5 overflow-y-auto text-xs text-text-secondary sm:grid-cols-2 lg:grid-cols-3">
            {(problemsExpanded ? allProblems : allProblems.slice(0, 3)).map(
              (problem, index) => (
                <li key={index} className="leading-snug">
                  • {problem}
                </li>
              ),
            )}
          </ul>
        </div>
      )}

      <div
        className={cn(
          "flex flex-row overflow-hidden border-t border-border bg-bg-base",
          contained ? "h-[430px]" : "min-h-[380px] flex-1 -mx-6 -mb-6",
        )}
      >
        <aside className="flex min-h-0 max-h-none w-60 shrink-0 flex-col border-r border-border bg-bg-subtle sm:w-72">
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-bg-base px-3">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[13px] font-semibold text-text-primary">
                Packages
              </span>
              <span className="rounded-full bg-border px-1.5 py-0.5 font-mono text-[13px] text-text-muted">
                {receiving.packages.length}
              </span>
            </div>
            {onAddPackage && (
              <Button
                size="sm"
                variant="secondary"
                loading={packageBusy}
                onClick={() =>
                  void onAddPackage().then((id) => {
                    if (id) setSelectedPackageId(id);
                  })
                }
                className="h-7 gap-1 px-2.5 text-[13px]"
                title="Add an empty package to count"
              >
                <PlusIcon className="h-3 w-3" />
                Add package
              </Button>
            )}
          </div>

          {receiving.packages.length > 6 && (
            <div className="border-b border-border/60 px-2 py-2">
              <Input
                size="sm"
                placeholder="Find a package number or product code"
                value={packageSearch}
                onChange={(event) => setPackageSearch(event.target.value)}
                className="h-8 bg-bg-base text-[13px]"
              />
            </div>
          )}

          <div className="flex-1 divide-y divide-border overflow-y-auto border-b border-border">
            {filteredPackagesWithIndex.map(({ pkg }) => {
              const isSelected = pkg.package_id === activePackage?.package_id;
              const hasProducts = packageHasProducts(pkg);
              return (
                <div
                  key={pkg.package_id}
                  className={cn(
                    "group relative flex w-full items-center gap-1 pr-2 transition-colors",
                    isSelected
                      ? "bg-brand-subtle text-text-primary"
                      : "text-text-primary hover:bg-bg-base",
                  )}
                >
                  {isSelected && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-1/2 h-6 w-1 -translate-y-1/2 rounded-r-full bg-brand"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedPackageId(pkg.package_id)}
                    aria-current={isSelected ? "true" : undefined}
                    className="flex min-w-0 flex-1 items-center justify-between gap-2 py-2.5 pl-4 pr-1 text-left"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          "h-2.5 w-2.5 shrink-0 rounded-full",
                          hasProducts ? "bg-success" : "bg-border-strong",
                        )}
                      />
                      <span className="truncate font-mono text-[13px] font-semibold">
                        Package #{pkg.package_no}
                      </span>
                    </span>
                    <span className="shrink-0 text-right font-mono text-xs text-text-muted">
                      {hasProducts
                        ? formatSets(packagePairs(pkg))
                        : "Not counted"}
                    </span>
                  </button>
                  {onDeletePackage && (
                    <IconButton
                      label={`Delete Package #${pkg.package_no}`}
                      size="sm"
                      disabled={packageBusy}
                      onClick={() => setPackageToDelete(pkg)}
                      className="shrink-0 opacity-60 transition-opacity group-hover:opacity-100 hover:bg-error-subtle hover:text-error"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                    </IconButton>
                  )}
                </div>
              );
            })}
            {filteredPackagesWithIndex.length === 0 && (
              <p className="p-4 text-center text-[13px] text-text-muted">
                {receiving.packages.length === 0
                  ? "No packages yet."
                  : "No package matches that search."}
              </p>
            )}
          </div>

          <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-t border-border/80 bg-bg-base px-3 py-2 text-[13px]">
            {(() => {
              const totalProducts = receiving.packages.reduce(
                (sum, pkg) =>
                  sum +
                  pkg.items.filter(
                    (item) =>
                      item.stock_code.trim() ||
                      (item.quantity_pairs ?? 0) > 0 ||
                      item.quantity > 0,
                  ).length,
                0,
              );
              return (
                <>
                  <span className="text-text-muted">Total</span>
                  <div className="text-right">
                    <div className="font-mono font-semibold text-text-primary">
                      {standalone ? (
                        formatTotalSets(counted)
                      ) : (
                        <>
                          <span
                            className={cn(
                              counted > expectedPairs && "text-error",
                            )}
                          >
                            {formatTotalSets(counted)}
                          </span>{" "}
                          / {formatTotalSets(expectedPairs)}
                        </>
                      )}
                    </div>
                    <div className="text-[11px] text-text-muted">
                      {totalProducts}{" "}
                      {totalProducts === 1 ? "product" : "products"}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </aside>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg-base">
          {activePackage ? (
            <>
              <div className="flex h-12 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-bg-subtle/20 px-4 sm:px-5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <PackageIcon className="h-4 w-4 shrink-0 text-text-muted" />
                  <h3 className="min-w-0 font-mono text-[13px] font-bold text-text-primary">
                    Package #{activePackage.package_no}
                  </h3>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[11px] font-medium",
                      packageHasProducts(activePackage)
                        ? "bg-success-subtle text-success"
                        : "bg-bg-subtle text-text-muted",
                    )}
                  >
                    {packageHasProducts(activePackage) ? "Counted" : "Empty"}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      shouldScrollRef.current = true;
                      addItem(activeIndex);
                    }}
                    className="h-7 gap-1 px-2.5 text-[13px]"
                    title="Add a product to this package"
                  >
                    <PlusIcon className="h-3 w-3" />
                    Add product
                  </Button>
                </div>
              </div>

              <div
                ref={tableScrollRef}
                className="min-h-0 flex-1 overflow-auto px-3 pt-3 sm:px-4"
              >
                {activePackage.items.length === 0 ? (
                  <div className="m-4 flex min-h-44 flex-col items-center justify-center rounded-lg border border-dashed border-border bg-bg-subtle/20 p-6 text-center">
                    <p className="text-[13px] font-medium text-text-primary">
                      No products yet. Press Add product.
                    </p>
                  </div>
                ) : (
                  <TableContainer className="rounded-none border-x border-b border-border shadow-none">
                    <Thead>
                      <Tr>
                        <Th className="!py-1 w-12 text-center">#</Th>
                        <Th
                          className="!py-1 min-w-[12rem]"
                          title={EDITABLE_COLUMN_HINT}
                        >
                          Product <EditMark />
                        </Th>
                        <Th
                          className="!py-1 min-w-[14rem]"
                          title={EDITABLE_COLUMN_HINT}
                        >
                          Colors & quantities <EditMark />
                        </Th>
                        <Th className="!py-1 w-36 text-right">Arrived</Th>
                        <Th className="!py-1 w-12" aria-label="Actions" />
                      </Tr>
                    </Thead>
                    <Tbody>
                      {activePackage.items.map((item, itemIndex) => {
                        const canonKey = canonicalStockCode(item.stock_code)
                          .trim()
                          .toLowerCase();
                        const standaloneRemainingColors =
                          standalone && canonKey
                            ? pendingNeeds.find(
                                (entry) =>
                                  canonicalStockCode(entry.stock_code)
                                    .trim()
                                    .toLowerCase() === canonKey,
                              )?.remaining_colors
                            : undefined;
                        const codeProblem = standalone
                          ? null
                          : receivedStockCodeProblem(item.stock_code, expected);
                        const colorProblem = standalone
                          ? colorQtyProblem(item.color_breakdown)
                          : (colorQtyProblem(item.color_breakdown) ??
                            receivedColorProblem(
                              item.stock_code,
                              item.color_breakdown,
                              expected,
                            ) ??
                            receivedColorQuantityProblem(
                              item.stock_code,
                              checkedReceiving,
                              expected,
                            ));

                        return (
                          <Tr
                            key={item.item_id}
                            ref={
                              itemIndex === activePackage.items.length - 1
                                ? lastItemRef
                                : undefined
                            }
                          >
                            <Td className="text-center font-mono text-[13px] text-text-muted">
                              {itemIndex + 1}
                            </Td>
                            {standalone ? (
                              <StandaloneCodeCell
                                label={`Stock code ${itemIndex + 1}`}
                                value={item.stock_code}
                                pendingNeeds={pendingNeeds}
                                problem={codeProblem ?? undefined}
                                onPick={(code) =>
                                  setStockCode(activeIndex, itemIndex, code)
                                }
                              />
                            ) : products && products.length > 0 ? (
                              <CodeCell
                                label={`Stock code ${itemIndex + 1}`}
                                value={item.stock_code}
                                products={products}
                                problem={codeProblem ?? undefined}
                                onPick={(code) =>
                                  setStockCode(activeIndex, itemIndex, code)
                                }
                              />
                            ) : (
                              <Td
                                className={cn(CELL_TD, codeProblem && CELL_ERR)}
                                title={codeProblem ?? undefined}
                              >
                                <SuggestInput
                                  label={`Stock code ${itemIndex + 1}`}
                                  placeholder="e.g. A1001"
                                  suggestions={STOCK_CODES}
                                  bare
                                  className={CELL}
                                  value={item.stock_code}
                                  onChange={(code) =>
                                    setStockCode(activeIndex, itemIndex, code)
                                  }
                                />
                              </Td>
                            )}
                            <ColorCell
                              label={`Colors for ${item.stock_code || "product"}`}
                              value={item.color_breakdown}
                              unit={item.unit}
                              problem={colorProblem ?? undefined}
                              remaining={
                                standalone
                                  ? standaloneRemainingColors &&
                                    Object.keys(standaloneRemainingColors)
                                      .length > 0
                                    ? standaloneRemainingColors
                                    : undefined
                                  : products && products.length > 0
                                    ? remainingColorPairs(
                                        item.stock_code,
                                        checkedReceiving,
                                        expected,
                                      )
                                    : undefined
                              }
                              remainingLabel={
                                standalone ? "Left to receive:" : undefined
                              }
                              blockedText={
                                !standalone &&
                                products &&
                                products.length > 0 &&
                                !item.stock_code.trim()
                                  ? "Choose the product first"
                                  : undefined
                              }
                              onChange={(breakdown) =>
                                setColorQty(activeIndex, itemIndex, breakdown)
                              }
                            />
                            <Td className="h-px !p-0 text-right align-top">
                              <div className="flex h-full min-h-8 items-center justify-end px-3.5 py-1">
                                <span className="font-mono text-[13px] font-bold text-text-primary">
                                  {formatStoredQuantity(
                                    item.quantity,
                                    item.unit,
                                  )}
                                </span>
                              </div>
                            </Td>
                            <Td className="!p-0 text-center align-middle">
                              <button
                                type="button"
                                onClick={() =>
                                  removeItem(activeIndex, itemIndex)
                                }
                                className="rounded p-1.5 text-text-muted transition-colors hover:bg-error-subtle hover:text-error"
                                title="Remove product"
                              >
                                <TrashIcon className="h-4 w-4" />
                              </button>
                            </Td>
                          </Tr>
                        );
                      })}
                    </Tbody>
                  </TableContainer>
                )}
              </div>

              <div className="flex h-12 shrink-0 items-center justify-between border-t border-border bg-bg-subtle/40 px-4 text-[13px] sm:px-5">
                <span className="text-text-muted">
                  Package subtotal · {activePackage.items.length}{" "}
                  {activePackage.items.length === 1 ? "product" : "products"}
                </span>
                <span className="font-mono text-[13px] font-bold text-text-primary">
                  {formatTotalSets(packagePairs(activePackage))}
                </span>
              </div>
            </>
          ) : (
            <div className="flex min-h-60 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-text-muted">
              <span>
                {receiving.packages.length === 0
                  ? "No packages recorded yet."
                  : "Select a package from the list to view its products."}
              </span>
              {receiving.packages.length === 0 && onAddPackage && (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={packageBusy}
                  onClick={() =>
                    void onAddPackage().then((id) => {
                      if (id) setSelectedPackageId(id);
                    })
                  }
                  className="gap-1.5"
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  Add package
                </Button>
              )}
            </div>
          )}
        </main>
      </div>

      <ConfirmDialog
        isOpen={packageToDelete !== null}
        title={
          packageToDelete
            ? `Delete Package #${packageToDelete.package_no}?`
            : "Delete package?"
        }
        message={
          packageToDelete
            ? packageHasProducts(packageToDelete)
              ? `Package #${packageToDelete.package_no} has ${packageToDelete.items.length} ${packageToDelete.items.length === 1 ? "product" : "products"} (${formatSets(packagePairs(packageToDelete))}). Deleting it will remove those counted items and renumber any remaining packages.`
              : `Delete empty Package #${packageToDelete.package_no}? Any remaining packages will be renumbered.`
            : ""
        }
        confirmLabel="Delete package"
        confirmVariant="destructive"
        loading={packageBusy}
        onCancel={() => {
          if (!packageBusy) setPackageToDelete(null);
        }}
        onConfirm={async () => {
          if (!packageToDelete || !onDeletePackage) return;
          try {
            await onDeletePackage(packageToDelete.package_id);
            setPackageToDelete(null);
          } catch {
            // Toast already shown by handler; keep dialog open or let user retry/cancel
          }
        }}
      />
    </div>
  );
}
