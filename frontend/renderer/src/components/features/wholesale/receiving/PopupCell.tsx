import React, { useEffect, useRef, useState } from "react";
import { cn } from "@renderer/lib/utils";
import { FloatingLayer } from "@renderer/components/features/wholesale/shared/ui";

/** A table cell that shows its value and, when clicked, opens a small popup just under
 *  it for filling in the details. The cell gets the same outline as a typed-in cell. */
export function PopupCell({
  label,
  display,
  problem,
  colSpan,
  align = "left",
  className,
  popupClassName,
  closeWhen = false,
  readOnly = false,
  children,
  onPopupClose,
}: {
  label: string;
  display: React.ReactNode;
  problem?: string;
  colSpan?: number;
  align?: "left" | "right";
  className?: string;
  popupClassName?: string;
  /** Close from an action inside the popup, such as opening a full edit dialog. */
  closeWhen?: boolean;
  /** Disable opening the popup and render as a static cell. */
  readOnly?: boolean;
  /** The popup's content; a function gets a `close` for content that should dismiss it. */
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
  /** Called when this popup closes, e.g. when clicking outside or pressing Escape. */
  onPopupClose?: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const prevOpenRef = useRef(open);
  const cellRef = useRef<HTMLTableCellElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (prevOpenRef.current && !open) {
      onPopupClose?.();
    }
    prevOpenRef.current = open;
  }, [open, onPopupClose]);

  useEffect(() => {
    if (closeWhen) setOpen(false);
  }, [closeWhen]);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent): void {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (cellRef.current?.contains(target) || popRef.current?.contains(target))
        return;
      // A dropdown opened from inside the popup lives in its own layer.
      if (target instanceof Element && target.closest("[data-floating-layer]"))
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
      colSpan={colSpan}
      className={cn(
        "h-px border-b border-r border-border p-0 align-top text-[13px] text-text-primary",
        !readOnly &&
          "focus-within:[outline:2px_solid_var(--color-brand)] focus-within:[outline-offset:-2px]",
        !readOnly &&
          open &&
          "[outline:2px_solid_var(--color-brand)] [outline-offset:-2px] bg-brand-subtle/20",
        !readOnly &&
          problem &&
          !open &&
          "[outline:2px_solid_var(--color-error)] [outline-offset:-2px]",
        className,
      )}
      title={readOnly ? undefined : problem}
    >
      {readOnly ? (
        <div
          className={cn(
            "flex h-full min-h-7 w-full items-center px-2.5 py-1",
            align === "right" ? "justify-end text-right" : "text-left",
          )}
        >
          {display}
        </div>
      ) : (
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className={cn(
            "flex h-full min-h-7 w-full items-center px-2.5 py-1 focus:outline-none",
            align === "right" ? "justify-end text-right" : "text-left",
          )}
        >
          {display}
        </button>
      )}
      {!readOnly && open && (
        <FloatingLayer
          anchorRef={cellRef}
          className={cn(
            "w-[26rem] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-2xl border border-border/80 bg-bg-base p-3.5 shadow-2xl ring-1 ring-black/[0.08] dark:ring-white/[0.12] animate-fade-in",
            popupClassName,
          )}
        >
          <div ref={popRef}>
            {typeof children === "function"
              ? children(() => setOpen(false))
              : children}
          </div>
        </FloatingLayer>
      )}
    </td>
  );
}
