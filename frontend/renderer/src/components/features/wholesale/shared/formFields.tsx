// The plain data-entry widgets every wholesale form is built from: labelled text/number
// fields, a suggest-as-you-type box, and the group/currency pickers. Pulled out of ui.tsx
// because they are a distinct concern from that file's page-chrome and layout primitives.

import { useEffect, useRef, useState } from "react";
import { cn } from "@renderer/lib/utils";
import { useDecimalText } from "@renderer/lib/decimalText";
import { ChevronDownIcon, PlusIcon } from "@renderer/components/ui/icons";
import { Input } from "@renderer/components/ui/Input";
import { Spinner } from "@renderer/components/ui/Spinner";
import { Textarea } from "@renderer/components/ui/Textarea";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { onlyDigits } from "@renderer/components/features/wholesale/shared/shared";
import { CopyButton, EDITABLE, FloatingLayer } from "./ui";

/** A value the reader can see but not change. */
export function ReadOnlyField({
  label,
  value,
  copyable = false,
  wrap = false,
  className,
}: {
  label: string;
  value: string;
  /** Shows a copy button — for the references people pass on to someone else. */
  copyable?: boolean;
  /** Lets long values remain fully visible instead of being truncated. */
  wrap?: boolean;
  className?: string;
}): React.JSX.Element {
  return (
    <div className={className}>
      <dt className="text-sm font-medium text-text-secondary mb-1.5">
        {label}
      </dt>
      <dd
        className={cn(
          "bg-bg-subtle border border-border rounded-md px-3 text-sm text-text-primary flex justify-between gap-2",
          wrap
            ? "min-h-10 h-auto items-start py-2 whitespace-normal break-words"
            : "h-10 items-center",
        )}
      >
        <span className={wrap ? "whitespace-normal break-words" : "truncate"}>
          {value || "—"}
        </span>
        {copyable && value && (
          <CopyButton value={value} what={label.toLowerCase()} />
        )}
      </dd>
    </div>
  );
}

/** A box typed straight into a table cell. */
export function CellInput({
  label,
  placeholder,
  value,
  numeric = false,
  decimal = false,
  maxDecimals,
  type = "text",
  multiline = false,
  suffix,
  error,
  className,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  /** Whole numbers only. */
  numeric?: boolean;
  /** A number with a decimal point (a price, a rate); the box keeps what is typed. */
  decimal?: boolean;
  /** With `decimal`: the most digits allowed after the point. */
  maxDecimals?: number;
  type?: "text" | "date";
  multiline?: boolean;
  /** A unit (Ks, THB) shown after the number while the cell is not being edited. It
   *  disappears when the cell is focused so only the number is left to change. */
  suffix?: string;
  /** Said plainly under the box when what was typed cannot be read. */
  error?: string;
  className?: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const [focused, setFocused] = useState(false);
  const decimalText = useDecimalText(value, onChange, maxDecimals);
  const numericVal = Number(value);
  const isInt = Math.abs(numericVal - Math.round(numericVal)) < 0.001;
  const shown =
    suffix && !focused && value !== "" && Number.isFinite(numericVal)
      ? `${numericVal.toLocaleString("en-US", {
          minimumFractionDigits: isInt ? 0 : 2,
          maximumFractionDigits: 2,
        })} ${suffix}`
      : decimal
        ? decimalText.text
        : value;
  return (
    <div className="flex flex-col gap-1">
      <div className="relative">
        {multiline ? (
          <>
            <Textarea
              aria-label={label}
              placeholder={placeholder}
              value={value}
              onChange={(event) => onChange(event.target.value)}
              className={cn(
                "min-h-9 px-2",
                EDITABLE,
                "placeholder:text-text-muted",
                error && "border-error focus-visible:ring-error",
                className,
              )}
              aria-invalid={error ? true : undefined}
            />
          </>
        ) : (
          <>
            <input
              type={type}
              inputMode={numeric ? "numeric" : decimal ? "decimal" : undefined}
              aria-label={label}
              placeholder={placeholder}
              value={shown}
              onFocus={() => setFocused(true)}
              onBlur={() => {
                setFocused(false);
                if (decimal) decimalText.settle();
              }}
              onChange={(event) => {
                if (decimal) return decimalText.change(event.target.value);
                onChange(
                  numeric ? onlyDigits(event.target.value) : event.target.value,
                );
              }}
              className={cn(
                "w-full h-8 rounded-md border border-border px-2.5 text-[13px] text-text-primary",
                EDITABLE,
                "placeholder:text-text-muted",
                "transition-all duration-150",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 focus-visible:ring-offset-bg-base focus:border-transparent",
                error && "border-error focus-visible:ring-error",
                className,
              )}
              aria-invalid={error ? true : undefined}
            />
          </>
        )}
      </div>
      {error && <span className="text-xs text-error">{error}</span>}
    </div>
  );
}

export type SuggestionEntry =
  | string
  | {
      value: string;
      label?: React.ReactNode;
      badge?: React.ReactNode;
      searchText?: string;
      onSelect?: () => void;
    };

/** Type a name, or pick one already used. Our own list rather than a native `<datalist>`,
 *  which the operating system draws and which therefore ignores the app's theme. */
export function SuggestInput({
  label,
  placeholder,
  suggestions,
  value,
  onChange,
  /** Inside a table cell there is no room for a label above the box. */
  bare = false,
  size,
  className,
  labelClassName,
  required,
  error,
  onBlur,
  onAddNew,
  addLabel = "Add",
  noun,
  confirmOnClose = true,
  revertOnCancel = false,
  footer,
  onPopupClose,
  onDismissed,
  popupClassName,
  popupListClassName,
  matchPopupWidth = true,
  showChevron = false,
  disabled = false,
}: {
  label: React.ReactNode;
  placeholder: string;
  suggestions: readonly SuggestionEntry[];
  value: string;
  onChange: (value: string) => void;
  bare?: boolean;
  size?: "sm" | "md";
  className?: string;
  labelClassName?: string;
  required?: boolean;
  error?: string;
  onBlur?: () => void;
  /** When the typed text is not in the list, offer to add it; called with the typed name. */
  onAddNew?: (name: string) => void | Promise<unknown>;
  /** What the add row says before the name, e.g. "Add new place". */
  addLabel?: string;
  /** Noun for the item being added, e.g. "carrier", "place", "fee type", "customer", "supplier". */
  noun?: string;
  /** When true, prompt user with a confirm dialog if popup closes with an unadded new value. Defaults to true when onAddNew is provided. */
  confirmOnClose?: boolean;
  /** When true, clears input if new value is not added to records (e.g. user cancels dialog or dismisses). */
  revertOnCancel?: boolean;
  /** Extra actions shown at the bottom of the suggestion popup. */
  footer?: React.ReactNode;
  /** Called when this menu is dismissed, including a click outside it. */
  onPopupClose?: () => void;
  /** Called when the user explicitly dismisses (skips or Escapes) the new item prompt. */
  onDismissed?: (name: string) => void;
  /** Extra sizing or layout classes for the suggestion popup. */
  popupClassName?: string;
  /** Extra sizing or layout classes for the scrollable popup contents. */
  popupListClassName?: string;
  /** Keeps the menu aligned to the input width unless this picker needs more room. */
  matchPopupWidth?: boolean;
  /** Shows a clickable chevron icon so combobox fields look and toggle like a dropdown. */
  showChevron?: boolean;
  /** Makes the text field and suggestion list read-only. */
  disabled?: boolean;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [addingNew, setAddingNew] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<string | null>(null);
  const [confirmingAdd, setConfirmingAdd] = useState(false);
  const dismissedRef = useRef<Set<string>>(new Set());
  const justAddedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLUListElement>(null);

  const query = value.trim().toLowerCase();
  const matches = suggestions.filter((entry) => {
    const search =
      typeof entry === "string" ? entry : (entry.searchText ?? entry.value);
    return query === "" ? true : search.toLowerCase().includes(query);
  });
  const canAdd =
    !!onAddNew &&
    query !== "" &&
    !suggestions.some((entry) => {
      const val = typeof entry === "string" ? entry : entry.value;
      return val.toLowerCase() === query;
    });

  const latestRef = useRef({
    value,
    query,
    canAdd,
    confirmOnClose,
    revertOnCancel,
    onAddNew,
    onChange,
    onPopupClose,
    onDismissed,
  });
  latestRef.current = {
    value,
    query,
    canAdd,
    confirmOnClose,
    revertOnCancel,
    onAddNew,
    onChange,
    onPopupClose,
    onDismissed,
  };

  const closePopupRef = useRef<(suppressConfirm?: boolean) => void>(() => {});

  function closePopup(suppressConfirm = false): void {
    setOpen(false);
    const {
      canAdd: currentCanAdd,
      query: currentQuery,
      value: currentValue,
      confirmOnClose: currentConfirmOnClose,
      revertOnCancel: currentRevertOnCancel,
      onPopupClose: currentOnPopupClose,
      onChange: currentOnChange,
    } = latestRef.current;
    currentOnPopupClose?.();
    if (
      !suppressConfirm &&
      currentConfirmOnClose &&
      currentCanAdd &&
      !justAddedRef.current &&
      !dismissedRef.current.has(currentQuery)
    ) {
      setPendingConfirm(currentValue.trim());
    } else if (
      !currentConfirmOnClose &&
      currentRevertOnCancel &&
      currentCanAdd &&
      !justAddedRef.current
    ) {
      currentOnChange("");
    }
  }
  closePopupRef.current = closePopup;

  useEffect(() => {
    if (!open) return;
    function handlePointer(event: PointerEvent): void {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        containerRef.current?.contains(target) ||
        dropdownRef.current?.contains(target)
      ) {
        return;
      }
      closePopupRef.current();
    }
    document.addEventListener("pointerdown", handlePointer, true);
    return () =>
      document.removeEventListener("pointerdown", handlePointer, true);
  }, [open]);

  return (
    <div className="relative" ref={containerRef}>
      <Input
        ref={inputRef}
        size={size}
        label={bare ? undefined : label}
        labelClassName={labelClassName}
        aria-label={bare && typeof label === "string" ? label : undefined}
        required={required}
        className={cn(EDITABLE, className)}
        placeholder={addingNew ? `Adding “${value.trim()}”...` : placeholder}
        value={value}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        error={error}
        disabled={disabled || addingNew}
        endIcon={
          addingNew ? <Spinner className="h-3.5 w-3.5 text-brand" /> : undefined
        }
        endAction={
          showChevron && !addingNew ? (
            <button
              type="button"
              tabIndex={-1}
              aria-label="Toggle options"
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (disabled) return;
                if (open) {
                  closePopup(true);
                } else {
                  setOpen(true);
                  inputRef.current?.focus();
                }
              }}
              className="rounded p-1 text-text-muted transition-colors hover:text-text-primary disabled:opacity-40"
            >
              <ChevronDownIcon
                className={cn(
                  "h-4 w-4 transition-transform duration-150",
                  open && "rotate-180",
                )}
              />
            </button>
          ) : undefined
        }
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onFocus={() => {
          if (!disabled) setOpen(true);
        }}
        onBlur={(event) => {
          onBlur?.();
          const related = event.relatedTarget;
          if (
            !(
              related instanceof Node &&
              (containerRef.current?.contains(related) ||
                dropdownRef.current?.contains(related))
            )
          ) {
            closePopupRef.current();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            const q = latestRef.current.query;
            const v = latestRef.current.value.trim();
            dismissedRef.current.add(q);
            latestRef.current.onDismissed?.(v);
            if (latestRef.current.revertOnCancel && latestRef.current.canAdd) {
              latestRef.current.onChange("");
            }
            closePopupRef.current(true);
          } else if (event.key === "Tab") {
            if (open) {
              closePopupRef.current();
            }
          }
        }}
      />
      {open && (matches.length > 0 || canAdd || footer) && (
        <FloatingLayer
          anchorRef={inputRef}
          matchAnchorWidth={matchPopupWidth}
          className={cn(
            "bg-bg-base border border-border/80 rounded-xl shadow-2xl ring-1 ring-black/[0.08] dark:ring-white/[0.12] animate-fade-in",
            popupClassName,
          )}
        >
          <ul
            ref={dropdownRef}
            role="listbox"
            className={cn("max-h-44 overflow-y-auto py-1", popupListClassName)}
          >
            {matches.map((entry) => {
              const name = typeof entry === "string" ? entry : entry.value;
              const badge = typeof entry === "string" ? null : entry.badge;
              const label =
                typeof entry === "string" ? name : (entry.label ?? name);
              const onSelect =
                typeof entry === "string" ? undefined : entry.onSelect;
              return (
                <li key={name}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={name === value}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (onSelect) {
                        onSelect();
                      } else {
                        onChange(name);
                      }
                      closePopup(true);
                    }}
                    className="w-full text-left px-3 py-2 text-sm text-text-secondary transition-colors duration-150 hover:bg-bg-subtle hover:text-text-primary flex items-center justify-between gap-2"
                  >
                    <span className="truncate">{label}</span>
                    {badge && (
                      <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-brand-subtle text-brand shrink-0">
                        {badge}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
            {canAdd && (
              <li>
                <button
                  type="button"
                  disabled={addingNew}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={async () => {
                    if (addingNew) return;
                    setAddingNew(true);
                    justAddedRef.current = true;
                    try {
                      await onAddNew?.(value.trim());
                      closePopup(true);
                    } catch {
                      // Handled by caller's toast
                    } finally {
                      setAddingNew(false);
                      justAddedRef.current = false;
                    }
                  }}
                  className={cn(
                    "flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-medium text-brand bg-brand-subtle/35 transition-colors duration-150 hover:bg-brand-subtle hover:text-brand cursor-pointer",
                    matches.length > 0 && "border-t border-brand/20",
                    addingNew && "opacity-75 cursor-wait",
                  )}
                >
                  {addingNew ? (
                    <Spinner className="h-4 w-4 shrink-0 text-brand" />
                  ) : (
                    <PlusIcon className="h-4 w-4 shrink-0 text-brand" />
                  )}
                  <span>
                    {addingNew ? "Adding" : addLabel}{" "}
                    <span className="font-bold text-brand bg-brand-subtle px-1.5 py-0.5 rounded border border-brand/30">
                      “{value.trim()}”
                    </span>
                    {addingNew ? "..." : ""}
                  </span>
                </button>
              </li>
            )}
            {footer && (
              <li
                className={cn(
                  (matches.length > 0 || canAdd) && "border-t border-border",
                )}
              >
                {footer}
              </li>
            )}
          </ul>
        </FloatingLayer>
      )}
      {pendingConfirm && (
        <ConfirmDialog
          isOpen={Boolean(pendingConfirm)}
          title={
            noun
              ? `New ${noun}: “${pendingConfirm}”`
              : `New item: “${pendingConfirm}”`
          }
          message={
            <span>
              Save{" "}
              <span className="font-semibold text-text-primary">
                “{pendingConfirm}”
              </span>{" "}
              to your {noun ? `${noun}s` : "records"} for future use?
            </span>
          }
          confirmLabel={noun ? `Save ${noun}` : "Save"}
          cancelLabel="Not now"
          loading={confirmingAdd}
          onConfirm={async () => {
            if (!onAddNew || confirmingAdd) return;
            setConfirmingAdd(true);
            justAddedRef.current = true;
            try {
              await onAddNew(pendingConfirm);
              setPendingConfirm(null);
            } catch {
              // Handled by caller's toast
            } finally {
              setConfirmingAdd(false);
              justAddedRef.current = false;
            }
          }}
          onCancel={() => {
            const trimmed = pendingConfirm.trim();
            dismissedRef.current.add(trimmed.toLowerCase());
            latestRef.current.onDismissed?.(trimmed);
            if (latestRef.current.revertOnCancel) {
              latestRef.current.onChange("");
            }
            setPendingConfirm(null);
          }}
        />
      )}
    </div>
  );
}
