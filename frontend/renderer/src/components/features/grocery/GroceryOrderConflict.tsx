import React, { useEffect, useState } from "react";

export interface OrderConflictInfo { code?: string; message?: string; updated_by?: string | null; updated_at?: string | null }
let lastConflict: OrderConflictInfo | null = null;

/** Remember the structured 409 detail so the banner can say who changed the order and when. */
export function setLastOrderConflict(body: unknown): void {
  const detail = (body as { detail?: unknown } | null)?.detail;
  lastConflict = typeof detail === "string" ? { message: detail }
    : detail && typeof detail === "object" ? (detail as OrderConflictInfo) : null;
}

/** Ask the browser to confirm before leaving while an existing order is being edited. */
export function useUnsavedChangesWarning(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const handler = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [active]);
}

interface Props {
  kind: "purchase" | "sale";
  /** Kept so existing callers need no change; the notice is now a short message only. */
  branchId?: string;
  orderNo?: string;
  orderId?: number;
  session?: unknown;
  draft?: string;
  onClose: () => void;
}

/** Short, dismissible notice. The editor stays untouched underneath it. */
export function GroceryOrderConflict({ kind, onClose }: Props) {
  const [info] = useState<OrderConflictInfo | null>(lastConflict);
  const label = kind === "purchase" ? "Stock In" : "Sale";
  const message = info?.message || `This ${label} was just changed by someone else.`;
  return (
    <div
      role="alert"
      className="mx-3 my-2 flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 shadow-sm dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
    >
      <span aria-hidden className="mt-0.5 text-base leading-none">⚠️</span>
      <p className="flex-1">{message}</p>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="-mr-1 -mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-lg leading-none text-amber-800 hover:bg-amber-200/60 dark:text-amber-100 dark:hover:bg-amber-800/60"
      >
        ×
      </button>
    </div>
  );
}
