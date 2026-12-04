import React, { useState } from "react";
import { cn } from "@renderer/lib/utils";
import { ChevronRightIcon } from "@renderer/components/ui/icons";
import {
  formatDate,
  formatKyat,
  groupByDateDescending,
} from "@renderer/components/features/wholesale/shared/shared";
import { getProductImageUrl } from "@renderer/components/features/wholesale/masterData/masterDataApi";
import { ProductPhotoViewerModal } from "@renderer/components/features/wholesale/shared/ProductPhotoViewerModal";

export interface SupplierHistoryEntry {
  id: string;
  date: string;
  voucherId?: string;
  voucherNo: string;
  type: "Payment" | "Transport cost";
  details: string;
  amount: number;
  imageUrl?: string | null;
  imageUrls?: string[];
}

function entryPhotoList(entry: SupplierHistoryEntry): string[] {
  const list = [...(entry.imageUrls ?? [])];
  if (entry.imageUrl && !list.includes(entry.imageUrl)) {
    list.unshift(entry.imageUrl);
  }
  return list.filter(Boolean);
}

/** Payments to a supplier and transportation costs on its vouchers, grouped by date (newest first). */
export function SupplierHistoryList({
  entries,
  onOpenVoucher,
}: {
  entries: SupplierHistoryEntry[];
  onOpenVoucher?: (
    voucherId: string,
    entryType?: SupplierHistoryEntry["type"],
  ) => void;
}): React.JSX.Element {
  const [viewerEntry, setViewerEntry] = useState<SupplierHistoryEntry | null>(
    null,
  );
  const dateGroups = groupByDateDescending(entries, (entry) => entry.date);

  return (
    <div className="space-y-4">
      <p className="px-1 text-xs text-text-muted">
        Payments and transport costs are recorded per voucher. Click any row to open it, or click a slip thumbnail to view photos.
      </p>
      {dateGroups.map((group) => {
        const dayTotal = group.items.reduce((sum, e) => sum + e.amount, 0);
        return (
          <section key={group.dateKey} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 px-1">
              <h4 className="text-xs font-semibold text-text-secondary">
                {group.label} ({group.items.length})
              </h4>
              <span className="font-mono text-xs font-semibold text-text-primary tabular-nums">
                {formatKyat(dayTotal)}
              </span>
            </div>
            <div className="overflow-hidden rounded-xl border border-border bg-bg-base shadow-xs">
              <div className="divide-y divide-border">
                {group.items.map((entry) => {
                  const photos = entryPhotoList(entry);
                  const canOpen = Boolean(entry.voucherId);
                  return (
                    <div
                      data-explain=""
                      key={entry.id}
                      role={canOpen ? "button" : undefined}
                      tabIndex={canOpen ? 0 : undefined}
                      onClick={() =>
                        entry.voucherId &&
                        onOpenVoucher?.(entry.voucherId, entry.type)
                      }
                      onKeyDown={(e) => {
                        if (!entry.voucherId) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onOpenVoucher?.(entry.voucherId, entry.type);
                        }
                      }}
                      className={cn(
                        "grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-left text-xs transition-colors sm:grid-cols-[minmax(0,0.9fr)_minmax(0,0.8fr)_minmax(0,1.6fr)_auto_auto]",
                        canOpen
                          ? "cursor-pointer hover:bg-brand-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
                          : "opacity-75",
                      )}
                    >
                      <span className="px-2 font-mono text-[11px] font-medium text-text-primary">
                        {entry.voucherNo}
                      </span>
                      <span
                        className={cn(
                          "px-2 text-[11px] font-medium",
                          entry.type === "Payment"
                            ? "text-success"
                            : "text-text-secondary",
                        )}
                      >
                        {entry.type}
                      </span>
                      <span className="col-span-3 min-w-0 whitespace-normal break-words px-2 text-[11px] text-text-muted sm:col-span-1">
                        {entry.details}
                      </span>
                      <span className="flex items-center justify-center px-1">
                        {photos.length > 0 ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setViewerEntry(entry);
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-bg-subtle px-1.5 py-1 transition hover:border-brand"
                            title="View slip photos"
                          >
                            <img
                              src={getProductImageUrl(photos[0]) ?? photos[0]}
                              alt={`${entry.type} slip`}
                              className="h-6 w-6 rounded object-cover"
                            />
                            {photos.length > 1 ? (
                              <span className="font-mono text-[11px] font-semibold text-text-secondary">
                                +{photos.length - 1}
                              </span>
                            ) : null}
                          </button>
                        ) : (
                          <span className="text-[11px] text-text-muted">—</span>
                        )}
                      </span>
                      <span className="inline-flex items-center justify-end gap-2 px-2">
                        <span
                          className={cn(
                            "text-right font-mono text-xs font-bold tabular-nums",
                            entry.type === "Payment"
                              ? "text-success"
                              : "text-text-primary",
                          )}
                        >
                          {formatKyat(entry.amount)}
                        </span>
                        {entry.voucherId && (
                          <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        );
      })}

      <ProductPhotoViewerModal
        isOpen={Boolean(viewerEntry)}
        onClose={() => setViewerEntry(null)}
        stockCode={
          viewerEntry
            ? `${viewerEntry.voucherNo} · ${viewerEntry.type}`
            : "Slip"
        }
        description={
          viewerEntry
            ? `${viewerEntry.details} · ${formatDate(viewerEntry.date)}`
            : "Slip photos"
        }
        initialIndex={0}
        photos={(viewerEntry ? entryPhotoList(viewerEntry) : []).map(
          (url, idx) => ({
            id: `history-photo-${idx}`,
            url: getProductImageUrl(url) ?? url,
          }),
        )}
      />
    </div>
  );
}
