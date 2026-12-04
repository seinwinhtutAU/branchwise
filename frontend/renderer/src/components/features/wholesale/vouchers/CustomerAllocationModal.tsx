import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "@renderer/components/ui/Modal";
import { Button } from "@renderer/components/ui/Button";
import { IconButton } from "@renderer/components/ui/IconButton";
import { Input } from "@renderer/components/ui/Input";
import { Select } from "@renderer/components/ui/Select";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  TrashIcon,
} from "@renderer/components/ui/icons";
import { ChipsWithTotal } from "@renderer/components/features/wholesale/shared/ChipsWithTotal";
import { RateField } from "@renderer/components/features/wholesale/shared/RateField";
import { SuggestInput } from "@renderer/components/features/wholesale/shared/ui";
import { PresetColorPicker } from "@renderer/components/features/wholesale/orders/PresetColorPicker";
import {
  serializeColorPairs,
} from "@renderer/components/features/wholesale/inventory/stock";
import {
  DEFAULT_CURRENCY,
  FOREIGN_CURRENCIES,
  isForeignCurrency,
  type CurrencyCode,
} from "@renderer/components/features/wholesale/shared/currency";
import { formatBaht } from "@renderer/components/features/wholesale/shared/baht";
import {
  colorQtyPairs,
  formatKyat,
} from "@renderer/components/features/wholesale/shared/shared";
import {
  PAIRS_PER,
  type Unit,
} from "@renderer/components/features/wholesale/shared/units";
import { cn } from "@renderer/lib/utils";
import {
  mergeColorBreakdowns,
  remainingStockColorsForRow,
  type CustomerAllocation,
  type GroupedProductRow,
} from "./voucherProductGrouping";

type DraftEntry = CustomerAllocation & { isStock?: boolean };

function blankAllocation(defaultPrice = 0, isStock = false): DraftEntry {
  return {
    customer_name: "",
    color_breakdown: "",
    selling_currency_code: DEFAULT_CURRENCY,
    selling_price: isStock ? 0 : defaultPrice,
    original_selling_price: null,
    selling_exchange_rate: null,
    delivered_quantity_pairs: 0,
    color_override: false,
    isStock,
  };
}

function buildInitialEntries(row: GroupedProductRow): DraftEntry[] {
  const base = row.baseLine;
  const unit: Unit = base.unit;
  const perUnit =
    unit === "pair"
      ? 1
      : (base.unit_conversions?.[unit] ?? PAIRS_PER[unit] ?? 6);
  const entries: DraftEntry[] = row.allocations.map((a) => ({
    ...a,
    isStock: false,
  }));

  if (entries.length === 0) {
    if (base.color_breakdown.trim()) {
      return [
        {
          ...blankAllocation(0, true),
          color_breakdown: base.color_breakdown,
        },
      ];
    }
    return [blankAllocation()];
  }

  const { pairsMap, totalPairs } = remainingStockColorsForRow(
    base.color_breakdown,
    unit,
    base.unit_conversions,
    row.allocations,
  );
  if (totalPairs > 0) {
    entries.push({
      ...blankAllocation(0, true),
      color_breakdown: serializeColorPairs(pairsMap, perUnit),
    });
  }
  return entries;
}

export function CustomerAllocationModal({
  open,
  onClose,
  row,
  customerNames,
  todayRate,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  row: GroupedProductRow;
  customerNames: string[];
  todayRate: number;
  onSave: (result: {
    allocations: CustomerAllocation[];
    totalBreakdown: string;
    totalPairs: number;
  }) => void;
}): React.JSX.Element {
  const base = row.baseLine;
  const unit: Unit = base.unit;

  const [allocs, setAllocs] = useState<DraftEntry[]>(() =>
    buildInitialEntries(row),
  );
  const [selectedIndex, setSelectedIndex] = useState<number | null>(() =>
    row.allocations.length === 0 && !base.color_breakdown.trim() ? 0 : null,
  );
  const [saveAttempted, setSaveAttempted] = useState(false);
  const initKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      initKeyRef.current = null;
      return;
    }
    if (initKeyRef.current === row.rowKey) return;
    initKeyRef.current = row.rowKey;
    setAllocs(buildInitialEntries(row));
    setSelectedIndex(
      row.allocations.length === 0 && !row.baseLine.color_breakdown.trim()
        ? 0
        : null,
    );
    setSaveAttempted(false);
  }, [open, row]);

  const totalBreakdown = useMemo(
    () =>
      mergeColorBreakdowns(
        allocs
          .filter((a) => a.color_breakdown.trim() !== "")
          .map((a) => ({
            text: a.color_breakdown,
            unit,
            conversions: base.unit_conversions,
          })),
        unit,
        base.unit_conversions,
      ),
    [allocs, unit, base.unit_conversions],
  );

  const totalPairs = useMemo(
    () => colorQtyPairs(totalBreakdown, unit, base.unit_conversions),
    [totalBreakdown, unit, base.unit_conversions],
  );

  const duplicateCustomer = useMemo(() => {
    const seen = new Set<string>();
    for (const a of allocs) {
      if (a.isStock) continue;
      const key = a.customer_name.trim().toLowerCase();
      if (!key) continue;
      if (seen.has(key)) return a.customer_name.trim();
      seen.add(key);
    }
    return null;
  }, [allocs]);

  const safeIndex =
    selectedIndex !== null && selectedIndex < allocs.length
      ? selectedIndex
      : null;
  const activeAlloc = safeIndex !== null ? (allocs[safeIndex] ?? null) : null;

  const hasStockRow = allocs.some((a) => a.isStock);

  function addCustomerAllocation(): void {
    const firstCustomerPrice =
      allocs.find((a) => !a.isStock && a.selling_price > 0)?.selling_price ?? 0;
    const next = [...allocs, blankAllocation(firstCustomerPrice, false)];
    setAllocs(next);
    setSelectedIndex(next.length - 1);
  }

  function addStockAllocation(): void {
    const existingIdx = allocs.findIndex((a) => a.isStock);
    if (existingIdx >= 0) {
      setSelectedIndex(existingIdx);
      return;
    }
    const next = [...allocs, blankAllocation(0, true)];
    setAllocs(next);
    setSelectedIndex(next.length - 1);
  }

  function updateActive(patch: Partial<DraftEntry>): void {
    if (safeIndex === null) return;
    setAllocs((prev) =>
      prev.map((item, i) => (i === safeIndex ? { ...item, ...patch } : item)),
    );
  }

  function removeAt(index: number): void {
    const next = allocs.filter((_, i) => i !== index);
    if (next.length === 0) {
      setAllocs([blankAllocation()]);
      setSelectedIndex(0);
      return;
    }
    setAllocs(next);
    setSelectedIndex((cur) => {
      if (cur === null) return null;
      if (cur === index) return null;
      return cur > index ? cur - 1 : cur;
    });
  }

  const missingQtyIndex = allocs.findIndex(
    (a) =>
      (a.isStock || a.customer_name.trim() !== "") &&
      colorQtyPairs(a.color_breakdown, unit, base.unit_conversions) <= 0,
  );
  const missingNameIndex = allocs.findIndex(
    (a) =>
      !a.isStock &&
      a.customer_name.trim() === "" &&
      colorQtyPairs(a.color_breakdown, unit, base.unit_conversions) > 0,
  );

  const liveError = duplicateCustomer
    ? `Duplicate customer: “${duplicateCustomer}”.`
    : null;

  const saveError =
    liveError ??
    (saveAttempted
      ? missingQtyIndex >= 0
        ? `Enter quantity for “${allocs[missingQtyIndex].isStock ? "Company stock" : allocs[missingQtyIndex].customer_name.trim()}”.`
        : missingNameIndex >= 0
          ? "Enter customer name."
          : null
      : null);

  function handleSave(): void {
    setSaveAttempted(true);
    if (duplicateCustomer) return;
    if (missingQtyIndex >= 0) {
      setSelectedIndex(missingQtyIndex);
      return;
    }
    if (missingNameIndex >= 0) {
      setSelectedIndex(missingNameIndex);
      return;
    }
    const customerAllocs: CustomerAllocation[] = allocs
      .filter(
        (a) =>
          !a.isStock &&
          a.customer_name.trim() !== "" &&
          colorQtyPairs(a.color_breakdown, unit, base.unit_conversions) > 0,
      )
      .map((a) => {
        const copy = { ...a };
        delete (copy as { isStock?: boolean }).isStock;
        return copy;
      });

    onSave({
      allocations: customerAllocs,
      totalBreakdown,
      totalPairs,
    });
    onClose();
  }

  const activeForeign =
    activeAlloc && !activeAlloc.isStock
      ? isForeignCurrency(activeAlloc.selling_currency_code)
      : false;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Assign customers · ${base.display_stock_code || base.stock_code}`}
      size="lg"
    >
      <div className="space-y-4 text-xs">
        {/* Layer 1: Live Total Ordered Summary (Customers + Stock) */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-bg-raised px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
              Ordered
            </span>
            {totalPairs > 0 ? (
              <ChipsWithTotal
                breakdown={totalBreakdown}
                unit={unit}
                totalPairs={totalPairs}
                conversions={base.unit_conversions}
              />
            ) : (
              <span className="text-text-muted">—</span>
            )}
          </div>
        </div>

        {/* Layer 2: Customer & Stock List with Dividers & Inline Accordion Editor */}
        <div className="space-y-2">
          <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/60 bg-bg-subtle/50">
            {allocs.map((alloc, index) => {
              const isSelected = index === safeIndex;
              const pairs = colorQtyPairs(
                alloc.color_breakdown,
                unit,
                base.unit_conversions,
              );
              const hasDelivered = alloc.delivered_quantity_pairs > 0;
              return (
                <div key={alloc.voucher_line_id ?? `alloc-${index}`}>
                  <div
                    onClick={() =>
                      setSelectedIndex((cur) => (cur === index ? null : index))
                    }
                    className={cn(
                      "flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 transition-colors",
                      isSelected ? "bg-brand-subtle" : "hover:bg-bg-subtle",
                    )}
                  >
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
                      <span className="flex min-w-[8rem] items-center gap-1.5 font-medium text-text-primary">
                        {isSelected ? (
                          <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-brand" />
                        ) : (
                          <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                        )}
                        {alloc.isStock ? (
                          <span className="text-text-secondary">
                            Company stock
                          </span>
                        ) : (
                          alloc.customer_name.trim() || (
                            <span className="text-text-muted">—</span>
                          )
                        )}
                      </span>
                      {alloc.color_breakdown.trim() ? (
                        <ChipsWithTotal
                          breakdown={alloc.color_breakdown}
                          unit={unit}
                          totalPairs={pairs}
                          conversions={base.unit_conversions}
                        />
                      ) : (
                        <span className="text-text-muted">—</span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <span className="font-mono text-text-primary">
                        {alloc.isStock
                          ? "—"
                          : isForeignCurrency(alloc.selling_currency_code) &&
                              (alloc.original_selling_price ?? 0) > 0
                            ? formatBaht(alloc.original_selling_price ?? 0)
                            : alloc.selling_price > 0
                              ? formatKyat(alloc.selling_price)
                              : "—"}
                      </span>
                      <span onClick={(e) => e.stopPropagation()}>
                        <IconButton
                          label={hasDelivered ? "Deliveries recorded" : "Remove"}
                          size="sm"
                          variant="ghost"
                          disabled={hasDelivered}
                          onClick={() => removeAt(index)}
                          className="text-text-muted hover:bg-error-subtle hover:text-error disabled:opacity-40"
                        >
                          <TrashIcon className="h-3.5 w-3.5" />
                        </IconButton>
                      </span>
                    </div>
                  </div>

                  {isSelected && activeAlloc && (
                    <div className="space-y-3 border-t border-border/60 p-3">
                      {!activeAlloc.isStock && (
                        <div className="flex flex-wrap items-end gap-2.5">
                          <div className="min-w-[11rem] flex-1">
                            <SuggestInput
                              label="Customer"
                              labelClassName="text-xs"
                              suggestions={customerNames}
                              placeholder="Customer name"
                              value={activeAlloc.customer_name}
                              onChange={(name) =>
                                updateActive({ customer_name: name })
                              }
                            />
                          </div>
                          <div className="w-24">
                            <Select
                              label="Currency"
                              size="sm"
                              value={activeAlloc.selling_currency_code}
                              onChange={(e) => {
                                const nextCur = e.target.value as CurrencyCode;
                                if (!isForeignCurrency(nextCur)) {
                                  updateActive({
                                    selling_currency_code: nextCur,
                                    original_selling_price: null,
                                    selling_exchange_rate: null,
                                  });
                                } else {
                                  const rate =
                                    activeAlloc.selling_exchange_rate ||
                                    todayRate ||
                                    0;
                                  const orig =
                                    activeAlloc.original_selling_price ?? 0;
                                  updateActive({
                                    selling_currency_code: nextCur,
                                    selling_exchange_rate: rate || null,
                                    selling_price:
                                      orig > 0 && rate > 0
                                        ? Math.round(orig * rate)
                                        : activeAlloc.selling_price,
                                  });
                                }
                              }}
                            >
                              <option value={DEFAULT_CURRENCY}>
                                {DEFAULT_CURRENCY}
                              </option>
                              {FOREIGN_CURRENCIES.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </Select>
                          </div>
                          {activeForeign ? (
                            <>
                              <div className="w-28">
                                <Input
                                  label={`Price (${activeAlloc.selling_currency_code})`}
                                  size="sm"
                                  inputMode="decimal"
                                  value={
                                    activeAlloc.original_selling_price != null
                                      ? String(
                                          activeAlloc.original_selling_price,
                                        )
                                      : ""
                                  }
                                  placeholder="0"
                                  onChange={(e) => {
                                    const orig = Number(e.target.value) || 0;
                                    const rate =
                                      activeAlloc.selling_exchange_rate ||
                                      todayRate ||
                                      0;
                                    updateActive({
                                      original_selling_price: orig,
                                      selling_price:
                                        orig > 0 && rate > 0
                                          ? Math.round(orig * rate)
                                          : 0,
                                    });
                                  }}
                                />
                              </div>
                              <div className="w-32">
                                <RateField
                                  labelClassName="text-xs font-semibold text-text-primary"
                                  value={
                                    activeAlloc.selling_exchange_rate != null
                                      ? String(
                                          activeAlloc.selling_exchange_rate,
                                        )
                                      : ""
                                  }
                                  onChange={(rate) => {
                                    const orig =
                                      activeAlloc.original_selling_price ?? 0;
                                    updateActive({
                                      selling_exchange_rate: rate || null,
                                      selling_price:
                                        orig > 0 && rate > 0
                                          ? Math.round(orig * rate)
                                          : activeAlloc.selling_price,
                                    });
                                  }}
                                />
                              </div>
                              <div className="pb-1.5 font-mono text-text-muted">
                                = {formatKyat(activeAlloc.selling_price)}
                              </div>
                            </>
                          ) : (
                            <div className="w-32">
                              <Input
                                label="Selling price (MMK)"
                                size="sm"
                                inputMode="numeric"
                                value={
                                  activeAlloc.selling_price
                                    ? String(activeAlloc.selling_price)
                                    : ""
                                }
                                placeholder="0"
                                onChange={(e) =>
                                  updateActive({
                                    selling_price:
                                      Number(
                                        e.target.value.replace(/\D/g, ""),
                                      ) || 0,
                                  })
                                }
                              />
                            </div>
                          )}
                        </div>
                      )}

                      <PresetColorPicker
                        value={activeAlloc.color_breakdown}
                        unit={unit}
                        conversions={base.unit_conversions}
                        onChange={(next) =>
                          updateActive({ color_breakdown: next })
                        }
                        className="border-0 bg-transparent p-0"
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={addCustomerAllocation}
              className="h-7 gap-1 px-2 text-xs text-brand"
            >
              <PlusIcon className="h-3 w-3" />
              Add customer
            </Button>
            {!hasStockRow && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={addStockAllocation}
                className="h-7 gap-1 px-2 text-xs text-text-secondary"
              >
                <PlusIcon className="h-3 w-3" />
                Add stock
              </Button>
            )}
          </div>
        </div>

        {saveError && (
          <p
            role="alert"
            className="rounded-md bg-error-subtle px-3 py-2 font-medium text-error"
          >
            {saveError}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={handleSave}>
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}
