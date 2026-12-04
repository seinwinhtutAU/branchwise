import { useCallback, useEffect, useRef, useState } from "react";
import { colorMeaning } from "./colorMeaning";
import { cn } from "@renderer/lib/utils";
import { colorDotClass } from "./orderColorUtils";
import {
  CheckIcon,
  CloseIcon,
  PlusIcon,
  TrashIcon,
} from "@renderer/components/ui/icons";
import {
  PAIRS_PER,
  formatSets,
  unitName,
  type Unit,
  type UnitConversions,
} from "@renderer/components/features/wholesale/shared/units";
import {
  colorNameProblem,
  parseColorQty,
} from "@renderer/components/features/wholesale/shared/shared";
import {
  addColor as persistServerColor,
  canonicalColorName,
  getActiveSession,
  useColors,
} from "@renderer/components/features/wholesale/masterData/masterData";

const PRESET_COLORS = [
  "Mix",
  "Black",
  "White",
  "Gray",
  "Brown",
  "Red",
  "Pink",
  "Orange",
  "Yellow",
  "Green",
  "Blue",
  "Purple",
] as const;

const CUSTOM_COLORS_STORAGE_KEY = "branchwise_custom_colors";

function getLegacyStoredColors(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_COLORS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (c): c is string => typeof c === "string" && Boolean(c.trim()),
        )
      : [];
  } catch {
    return [];
  }
}

function clearLegacyStoredColors(): void {
  try {
    localStorage.removeItem(CUSTOM_COLORS_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export interface PresetColorPickerProps {
  /** The raw breakdown string, e.g. "black10s,white20s" */
  value: string;
  onChange: (nextBreakdown: string) => void;
  unit?: Unit;
  disabled?: boolean;
  /** Wholesale lines are counted in sets, so callers can hide the per-colour unit picker. */
  showUnit?: boolean;
  className?: string;
  /** Limits the choice to colours that are actually there: the most of each colour, in
   *  pairs, keyed by lower-case colour name. Every other standard colour is shown greyed
   *  out and cannot be picked, there is no "Custom" colour, and a quantity stops at the
   *  most available. Left out, any colour and any quantity can be entered. */
  allowed?: Record<string, number>;
  /** How many pairs make a set or a dozen, for capping quantities against `allowed`. */
  conversions?: UnitConversions;
  /** Optional header context rendered inside the same top card above `remaining` (e.g. warehouse pool chips). */
  topContext?: React.ReactNode;
  /** Pairs of each colour still to come, keyed by lower-case colour name. Shown as chips
   *  above the colour choices. A negative number means more than expected was entered. */
  remaining?: Record<string, number>;
  /** What the chips above the choices are called. */
  remainingLabel?: string;
  /** When true, `allowed` still restricts which colours can be picked, but does not clamp typed quantities. */
  allowOverCap?: boolean;
}

/** "Grey" and "Gray" (or server synonyms) are one colour key, keeping each entry's display spelling. */
const sameColor = (color: string): string => canonicalColorName(color);

const UNIT_SUFFIX: Record<Unit, string> = {
  pair: "p",
  set: "s",
  dozen: "d",
};

function serializeEntries(entries: ReturnType<typeof parseColorQty>): string {
  return entries
    .filter((entry) => entry.color.trim())
    .map((entry) => {
      const entryUnit = entry.unit ?? "set";
      return `${entry.color.trim().toLowerCase()}${Math.max(0, Math.floor(entry.qty))}${UNIT_SUFFIX[entryUnit]}`;
    })
    .join(",");
}

export function PresetColorPicker({
  value,
  onChange,
  unit = "set",
  disabled = false,
  showUnit = true,
  className,
  allowed,
  conversions = PAIRS_PER,
  topContext,
  remaining,
  remainingLabel = "Left to count:",
  allowOverCap = false,
}: PresetColorPickerProps): React.JSX.Element {
  type Entry = ReturnType<typeof parseColorQty>[number] & { unit: Unit };
  const toEntries = useCallback(
    (text: string): Entry[] =>
      parseColorQty(text).map((entry) => ({
        ...entry,
        unit: entry.unit ?? unit,
      })),
    [unit],
  );
  // The rows live here, not only in `value`: a color whose number was just deleted is no longer
  // part of the text but its row has to stay so the number can be typed again. `value` only
  // replaces the rows when it changes from outside (All, Clear, another cell).
  const [entries, setEntries] = useState<Entry[]>(() => toEntries(value));
  const meaning = useCallback(
    (text: string): string => colorMeaning(text, unit, conversions),
    [unit, conversions],
  );
  const sent = useRef(meaning(value));
  useEffect(() => {
    if (meaning(value) === sent.current) return;
    sent.current = meaning(value);
    setEntries(toEntries(value));
  }, [value, meaning, toEntries]);
  const serverColors = useColors();
  const [customColor, setCustomColor] = useState("");
  const [customError, setCustomError] = useState("");
  const [colorFilter, setColorFilter] = useState("");
  const [showCustomInput, setShowCustomInput] = useState(false);
  const migratedRef = useRef(false);

  // One-time migration of legacy localStorage custom colors to server `wholesale_colors`.
  useEffect(() => {
    if (migratedRef.current || !getActiveSession() || serverColors.length === 0) {
      return;
    }
    migratedRef.current = true;
    const legacy = getLegacyStoredColors();
    if (legacy.length === 0) return;
    void (async () => {
      for (const name of legacy) {
        if (colorNameProblem(name)) continue;
        if (serverColors.some((existing) => sameColor(existing) === sameColor(name))) {
          continue;
        }
        try {
          await persistServerColor(name);
        } catch {
          // Ignore duplicates or server rejections during background migration.
        }
      }
      clearLegacyStoredColors();
    })();
  }, [serverColors]);

  const paletteColors: readonly string[] =
    serverColors.length > 0 ? serverColors : PRESET_COLORS;

  const selectedColors = new Set(
    entries.map((entry) => sameColor(entry.color)),
  );
  // The spelling `allowed` uses for a colour, so a pick matches what is actually there.
  const spelled = (color: string): string =>
    (allowed &&
      Object.keys(allowed).find(
        (key) => sameColor(key) === sameColor(color),
      )) ||
    color.toLowerCase();

  function updateEntries(nextEntries: Entry[]): void {
    setEntries(nextEntries);
    const text = serializeEntries(nextEntries.filter((entry) => entry.qty > 0));
    sent.current = meaning(text);
    onChange(text);
  }

  const canPick = (color: string): boolean =>
    !allowed || (allowed[spelled(color)] ?? 0) > 0;
  // The most of a colour that can be typed in the given unit (no limit when unrestricted).
  function capFor(color: string, entryUnit: Unit): number {
    if (!allowed) return Number.POSITIVE_INFINITY;
    return Math.floor((allowed[spelled(color)] ?? 0) / conversions[entryUnit]);
  }
  // Colours that can be chosen but are not in the standard list (e.g. Beige, or unindexed color).
  const extraColors = allowed
    ? Object.keys(allowed).filter(
        (color) =>
          allowed[color] > 0 &&
          !paletteColors.some(
            (preset) => sameColor(preset) === sameColor(color),
          ),
      )
    : [];

  const customColorsToDisplay = allowed
    ? []
    : entries
        .map((e) => e.color.trim())
        .filter(
          (c) =>
            c &&
            !paletteColors.some((p) => sameColor(p) === sameColor(c)),
        )
        .filter(
          (c, idx, arr) =>
            arr.findIndex((other) => sameColor(other) === sameColor(c)) === idx,
        );

  const filterNeedle = colorFilter.trim().toLowerCase();
  const basePalette = [...paletteColors, ...extraColors]
    .filter((c) => !filterNeedle || c.toLowerCase().includes(filterNeedle))
    .sort((a, b) => {
      if (!allowed) return 0;
      const aPick = canPick(a) ? 0 : 1;
      const bPick = canPick(b) ? 0 : 1;
      return aPick - bPick;
    });

  function addColor(colorName: string): void {
    const clean = spelled(colorName.trim());
    if (!clean || selectedColors.has(sameColor(clean)) || !canPick(clean))
      return;
    // A colour with less than one whole set available starts out counted in pairs.
    const startUnit = capFor(clean, unit) >= 1 ? unit : "pair";
    updateEntries([
      ...entries,
      {
        color: clean,
        qty: Math.min(1, capFor(clean, startUnit)) || 1,
        unit: startUnit,
      },
    ]);
  }

  function addRemainingColor(colorName: string, pairs: number): void {
    if (disabled || pairs <= 0) return;
    const clean = spelled(colorName.trim());
    if (!clean || !canPick(clean)) return;
    const existingIndex = entries.findIndex(
      (entry) => sameColor(entry.color) === sameColor(clean),
    );
    const toQtyAndUnit = (
      totalPairs: number,
      preferredUnit: Unit,
    ): { qty: number; unit: Unit } => {
      const targetUnit: Unit =
        totalPairs % conversions[preferredUnit] === 0
          ? preferredUnit
          : totalPairs % conversions[unit] === 0
            ? unit
            : "pair";
      const rawQty = Math.max(1, Math.round(totalPairs / conversions[targetUnit]));
      const capped = allowOverCap
        ? rawQty
        : Math.min(rawQty, capFor(clean, targetUnit));
      return { qty: capped, unit: targetUnit };
    };
    if (existingIndex >= 0) {
      const current = entries[existingIndex];
      const currentPairs = current.qty * conversions[current.unit];
      const next = toQtyAndUnit(currentPairs + pairs, current.unit);
      if (next.qty <= 0) return;
      updateEntries(
        entries.map((entry, idx) =>
          idx === existingIndex ? { ...entry, ...next } : entry,
        ),
      );
      return;
    }
    const next = toQtyAndUnit(pairs, unit);
    if (next.qty <= 0) return;
    updateEntries([...entries, { color: clean, ...next }]);
  }

  async function handleAddCustom(): Promise<void> {
    const trimmed = customColor.trim();
    if (!trimmed) return;
    const problem = colorNameProblem(trimmed);
    if (problem) {
      setCustomError(problem);
      return;
    }
    setCustomError("");
    addColor(trimmed);
    setCustomColor("");
    setShowCustomInput(false);
    if (
      getActiveSession() &&
      !paletteColors.some((p) => sameColor(p) === sameColor(trimmed))
    ) {
      try {
        await persistServerColor(trimmed);
      } catch {
        // Keep entry on the form even if color library save rejects a synonym.
      }
    }
  }

  const hasRemaining = Boolean(remaining && Object.keys(remaining).length > 0);

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {(topContext || hasRemaining) && (
        <div className="space-y-2 rounded-xl border border-border/70 bg-bg-subtle/60 p-2.5">
          {topContext && <div>{topContext}</div>}
          {hasRemaining && remaining && (
            <div
              className={cn(
                topContext && "border-t border-border/60 pt-2",
              )}
            >
              <label className="mb-1.5 block text-xs font-semibold text-text-muted">
                {remainingLabel}
              </label>
              <div className="flex max-h-28 flex-wrap items-center gap-2 overflow-y-auto pr-1">
                {Object.entries(remaining).map(([color, pairs]) => {
                  const clickable = !disabled && pairs > 0 && canPick(color);
                  return (
                    <button
                      key={color}
                      type="button"
                      disabled={!clickable}
                      title={
                        clickable
                          ? `Fill ${formatSets(pairs, conversions)} of ${color}`
                          : undefined
                      }
                      onClick={() => addRemainingColor(color, pairs)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded border border-border bg-bg-base px-1.5 py-0 text-[11px] leading-5 font-medium text-text-secondary transition-colors",
                        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand",
                        clickable &&
                          "cursor-pointer hover:border-brand hover:bg-brand-subtle hover:text-text-primary",
                        pairs === 0 && "opacity-50 cursor-default",
                        pairs < 0 && "border-error bg-error-subtle text-error cursor-default",
                      )}
                    >
                      <span
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full border",
                          colorDotClass(color),
                        )}
                      />
                      <span className="capitalize">{color}</span>
                      <span className="font-mono font-semibold tabular-nums text-text-primary">
                        {pairs < 0
                          ? `${formatSets(-pairs, conversions)} over`
                          : formatSets(pairs, conversions)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label className="block text-xs font-medium text-text-muted">
            Choose colors:
          </label>
          {paletteColors.length + extraColors.length > 10 && (
            <input
              type="text"
              value={colorFilter}
              onChange={(event) => setColorFilter(event.target.value)}
              placeholder="Filter colors..."
              className="h-6 w-32 rounded border border-border bg-bg-base px-2 text-[11px] text-text-primary focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
            />
          )}
        </div>
        <div className="flex max-h-28 flex-wrap items-center gap-2 overflow-y-auto pr-1">
          {basePalette.map((color) => {
            const isSelected = selectedColors.has(sameColor(color));
            const pickable = canPick(color);
            return (
              <button
                key={color}
                type="button"
                disabled={disabled || !pickable}
                title={pickable ? undefined : "Not available"}
                onClick={() => addColor(color)}
                className={cn(
                  "inline-flex items-center gap-1 rounded border px-1.5 py-0 text-[11px] leading-5 font-medium transition-all",
                  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand",
                  isSelected
                    ? "border-brand bg-brand-subtle font-semibold text-brand shadow-2xs"
                    : "border-border bg-bg-subtle text-text-secondary hover:text-text-primary",
                  (disabled || !pickable) && "cursor-not-allowed opacity-40",
                )}
              >
                <span
                  className={cn(
                    "h-2 w-2 shrink-0 rounded-full border",
                    colorDotClass(color),
                  )}
                />
                <span className="capitalize">{color}</span>
                {isSelected && (
                  <CheckIcon className="ml-0.5 h-3 w-3 text-brand" />
                )}
              </button>
            );
          })}

          {customColorsToDisplay.map((color) => {
            const isSelected = selectedColors.has(sameColor(color));
            const pickable = canPick(color);
            return (
              <div
                key={color}
                className="group relative inline-flex items-center"
              >
                <button
                  type="button"
                  disabled={disabled || !pickable}
                  title={pickable ? undefined : "Not available"}
                  onClick={() => addColor(color)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded border px-1.5 py-0 text-[11px] leading-5 font-medium transition-all",
                    "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand",
                    isSelected
                      ? "border-brand bg-brand-subtle font-semibold text-brand shadow-2xs"
                      : "border-border bg-bg-subtle text-text-secondary hover:text-text-primary",
                    (disabled || !pickable) && "cursor-not-allowed opacity-40",
                  )}
                >
                  <span
                    className={cn(
                      "h-2 w-2 shrink-0 rounded-full border",
                      colorDotClass(color),
                    )}
                  />
                  <span className="capitalize">{color}</span>
                  {isSelected && (
                    <CheckIcon className="ml-0.5 h-3 w-3 text-brand" />
                  )}
                </button>
              </div>
            );
          })}

          {allowed ? null : !showCustomInput ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setCustomError("");
                setShowCustomInput(true);
              }}
              className="inline-flex items-center gap-1 rounded border border-brand bg-brand-subtle px-1.5 py-0 text-[11px] leading-5 font-semibold text-brand shadow-2xs hover:bg-brand hover:text-white transition-all cursor-pointer"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>Custom...</span>
            </button>
          ) : (
            <div className="inline-flex flex-col gap-1">
              <div className="inline-flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  placeholder="e.g. Mix (No White)"
                  value={customColor}
                  onChange={(event) => {
                    const nextVal = event.target.value;
                    setCustomColor(nextVal);
                    setCustomError(nextVal.trim() ? (colorNameProblem(nextVal) ?? "") : "");
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleAddCustom();
                    } else if (event.key === "Escape") {
                      event.stopPropagation();
                      setCustomError("");
                      setShowCustomInput(false);
                    }
                  }}
                  className="h-7 w-36 rounded-md border border-brand/40 bg-bg-base px-2 text-xs text-text-primary focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
                />
                <button
                  type="button"
                  disabled={!customColor.trim() || Boolean(customError)}
                  onClick={() => void handleAddCustom()}
                  className="rounded-md bg-brand px-2.5 py-1 text-xs font-semibold text-white shadow-xs hover:bg-brand-hover transition-colors cursor-pointer disabled:opacity-40"
                >
                  Add
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCustomError("");
                    setShowCustomInput(false);
                  }}
                  className="px-1 text-xs text-text-muted hover:text-text-primary"
                  aria-label="Cancel custom color"
                >
                  <CloseIcon className="h-3.5 w-3.5" />
                </button>
              </div>
              {customError && (
                <span className="text-[11px] font-medium text-error" role="alert">
                  {customError}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {entries.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold text-text-muted">
              Quantity per color:
            </label>
            <span className="text-[11px] font-mono font-medium text-text-muted">
              {entries.filter((e) => e.qty > 0).length} colors entered
            </span>
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-2">
            {entries.map((entry, index) => (
              <div
                key={`${entry.color}-${index}`}
                className="flex items-center justify-between gap-2 rounded-md border border-border/80 bg-bg-subtle/50 p-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      "h-2.5 w-2.5 shrink-0 rounded-full border",
                      colorDotClass(entry.color),
                    )}
                  />
                  <span className="truncate text-xs font-semibold capitalize text-text-primary">
                    {entry.color}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <input
                    type="text"
                    inputMode="numeric"
                    disabled={disabled}
                    value={entry.qty > 0 ? entry.qty : ""}
                    placeholder="0"
                    aria-label={`${entry.color} quantity`}
                    onChange={(event) => {
                      const digits = event.target.value.replace(/\D/g, "");
                      const rawQty = digits ? Number(digits) : 0;
                      const nextEntries = entries.map(
                        (current, currentIndex) =>
                          currentIndex === index
                            ? {
                                ...current,
                                qty: allowOverCap
                                  ? rawQty
                                  : Math.min(
                                      rawQty,
                                      capFor(current.color, current.unit),
                                    ),
                              }
                            : current,
                      );
                      updateEntries(nextEntries);
                    }}
                    className="h-7 w-14 rounded border border-border bg-bg-base px-2 text-right text-xs font-medium tabular-nums text-text-primary focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
                  />
                  {showUnit && (
                    <select
                      value={entry.unit}
                      disabled={disabled}
                      aria-label={`${entry.color} quantity unit`}
                      onChange={(event) => {
                        const nextEntries = entries.map(
                          (current, currentIndex) =>
                            currentIndex === index
                              ? {
                                  ...current,
                                  unit: event.target.value as Unit,
                                  qty: allowOverCap
                                    ? current.qty
                                    : Math.min(
                                        current.qty,
                                        capFor(
                                          current.color,
                                          event.target.value as Unit,
                                        ),
                                      ),
                                }
                              : current,
                        );
                        updateEntries(nextEntries);
                      }}
                      className="h-7 w-20 rounded border border-border bg-bg-base px-1.5 text-xs text-text-primary focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand"
                    >
                      <option value="set">{unitName("set", 2)}</option>
                      <option value="pair">{unitName("pair", 2)}</option>
                      <option value="dozen">{unitName("dozen", 2)}</option>
                    </select>
                  )}
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      updateEntries(
                        entries.filter((_, rowIndex) => rowIndex !== index),
                      )
                    }
                    title={`Remove ${entry.color}`}
                    aria-label={`Remove ${entry.color}`}
                    className="ml-0.5 rounded p-1 text-text-muted transition-colors hover:text-error"
                  >
                    <TrashIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
