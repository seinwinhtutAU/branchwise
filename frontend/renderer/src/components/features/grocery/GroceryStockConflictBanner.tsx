import React, { useState } from "react";

export interface StockConflictMovement {
  id: number;
  ref_type: string;
  ref_id: number;
  qty_change: number;
  balance_after: number;
  reason?: string | null;
  created_at?: string | null;
}

export interface StockConflictState {
  startUnits: number;
  currentUnits: number;
  currentVersion: number;
  recentMovements: StockConflictMovement[];
}

export function parseStockConflict(
  errBody: unknown,
  startUnits: number,
): StockConflictState | null {
  if (!errBody || typeof errBody !== "object") return null;
  const detail = (errBody as { detail?: unknown }).detail;
  if (!detail || typeof detail !== "object") return null;
  const d = detail as Record<string, unknown>;
  if (d.code !== "STOCK_CHANGED") return null;
  return {
    startUnits,
    currentUnits: Number(d.current_units ?? 0),
    currentVersion: Number(d.current_version ?? 0),
    recentMovements: Array.isArray(d.recent_movements)
      ? (d.recent_movements as StockConflictMovement[])
      : [],
  };
}

function formatMovementLabel(refType: string, isMy: boolean): string {
  const key = (refType || "").toUpperCase();
  if (key === "SALE") return isMy ? "အရောင်း (Sale)" : "Sale";
  if (key === "PURCHASE") return isMy ? "အဝယ်သွင်း (Stock In)" : "Stock In";
  if (key === "ADJUSTMENT") return isMy ? "လက်ကျန်ပြင်ဆင်မှု" : "Stock Count";
  if (key.includes("SALE") && (key.includes("VOID") || key.includes("DELETE") || key.includes("RESTORE"))) {
    return isMy ? "အရောင်းပယ်ဖျက်မှု" : "Sale Cancelled";
  }
  if (key.includes("PURCHASE") && (key.includes("VOID") || key.includes("DELETE") || key.includes("REVERSE"))) {
    return isMy ? "အဝယ်ပယ်ဖျက်မှု" : "Stock In Cancelled";
  }
  return refType;
}

function summarizeOperations(movements: StockConflictMovement[], isMy: boolean): string {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const m of movements) {
    const label = formatMovementLabel(m.ref_type, false);
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  if (labels.length === 0) {
    return isMy ? "Stock Update" : "stock update";
  }
  return labels.slice(0, 2).join(" / ");
}

/** Compact, app-styled stocktake conflict banner with collapsible movement details. */
export function GroceryStockConflictBanner({
  conflict,
  onAcceptVersion,
  lang = "en",
}: {
  conflict: StockConflictState;
  onAcceptVersion: (nextVersion: number, nextStartUnits: number) => void;
  lang?: "en" | "my";
}): React.JSX.Element {
  const [showDetails, setShowDetails] = useState(false);
  const isMy = lang === "my";
  const opsSummary = summarizeOperations(conflict.recentMovements, isMy);

  return (
    <div
      role="alert"
      className="rounded-2xl border border-amber-500/30 bg-bg-base shadow-sm overflow-hidden"
    >
      <div className="p-3.5 flex items-start gap-3">
        <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z" />
          </svg>
        </div>

        <div className="flex-1 min-w-0 space-y-2">
          <div className="space-y-0.5">
            <p className="text-sm font-semibold text-text-primary leading-snug">
              {isMy
                ? "စာရင်းစစ်နေစဉ် လက်ကျန်ပြောင်းသွားပါသည်"
                : "Stock changed during your count"}
            </p>
            <p className="text-xs text-text-muted leading-relaxed">
              {isMy ? (
                <>
                  အခြားသူတစ်ဦးမှ <span className="font-semibold text-text-primary">{opsSummary}</span> ပြုလုပ်လိုက်ပါသည်။ ပြန်ရေတွက်ပြီးမှ ပြင်ဆင်ပါ။
                </>
              ) : (
                <>
                  Another staff recorded a <span className="font-semibold text-text-primary">{opsSummary}</span>. Please recount before saving.
                </>
              )}
            </p>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex items-center gap-2 rounded-lg bg-bg-subtle border border-border px-2.5 py-1 text-xs">
              <span className="text-text-muted">
                {isMy ? "အရင်:" : "Before:"}{" "}
                <strong className="font-mono text-text-primary">{conflict.startUnits}</strong>
              </span>
              <span className="text-text-muted">→</span>
              <span className="text-text-muted">
                {isMy ? "ယခု:" : "Now:"}{" "}
                <strong className="font-mono text-amber-600 dark:text-amber-400">{conflict.currentUnits} pc</strong>
              </span>
            </div>

            {conflict.recentMovements.length > 0 && (
              <button
                type="button"
                onClick={() => setShowDetails((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-text-muted hover:text-text-primary cursor-pointer"
              >
                <span>
                  {showDetails
                    ? isMy ? "ပြန်ပိတ်ရန်" : "Hide details"
                    : isMy ? "အသေးစိတ်ကြည့်ရန်" : "View details"}
                </span>
                <svg
                  className={`w-3.5 h-3.5 transition-transform duration-150 ${showDetails ? "rotate-180" : ""}`}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                </svg>
              </button>
            )}
          </div>

          {showDetails && conflict.recentMovements.length > 0 && (
            <ul className="rounded-xl bg-bg-subtle border border-border px-3 py-2 space-y-1 text-xs">
              {conflict.recentMovements.slice(0, 5).map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2">
                  <span className="text-text-muted truncate">
                    {formatMovementLabel(m.ref_type, isMy)}
                    {m.reason ? ` (${m.reason})` : ""}
                  </span>
                  <span className="font-mono text-text-primary shrink-0">
                    {m.qty_change >= 0 ? `+${m.qty_change}` : m.qty_change} pc{" "}
                    <span className="text-text-muted">({m.balance_after} pc)</span>
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="pt-0.5">
            <button
              type="button"
              onClick={() => onAcceptVersion(conflict.currentVersion, conflict.currentUnits)}
              className="inline-flex items-center justify-center rounded-xl bg-amber-500 hover:bg-amber-600 text-white px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer"
            >
              {isMy
                ? "ပြန်ရေတွက်ပြီး — ဆက်သိမ်းမည်"
                : "I've recounted — Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
