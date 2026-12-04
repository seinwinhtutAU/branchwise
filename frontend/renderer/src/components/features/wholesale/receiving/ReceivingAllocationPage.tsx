import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { hasTextSelection } from "@renderer/lib/selection";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { ChevronLeftIcon, SearchIcon } from "@renderer/components/ui/icons";
import { WHOLESALE_QUERY_KEYS } from "../shared/queryKeys";
import { fetchReceivingProductList } from "./receivingsApi";
import { ReceivingAllocationTable } from "./ReceivingAllocationTable";
import {
  DEFAULT_TAB_DATE_FILTER,
  TabDateFilter,
  matchesDateRange,
  type TabDateFilterValue,
} from "../shared/directory/TabDateFilter";

export function ReceivingAllocationPage({
  session,
  gate,
  onBack,
  onOpenVoucher,
}: {
  session: Session;
  gate: string;
  onBack: () => void;
  onOpenVoucher?: (voucherId: string) => void;
}): React.JSX.Element {
  const [search, setSearch] = useState("");
  const [unallocatedOnly, setUnallocatedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [dateFilter, setDateFilter] = useState<TabDateFilterValue>(
    DEFAULT_TAB_DATE_FILTER,
  );
  const query = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.receivings, "allocation-overview", gate],
    queryFn: () => fetchReceivingProductList(session, { gate }),
    enabled: Boolean(gate.trim()),
  });
  const rows = query.data ?? [];
  const unallocatedCount = rows.filter((row) =>
    row.sources.some(
      (src) =>
        src.unmatched_pairs > 0 &&
        matchesDateRange(src.received_on, dateFilter),
    ),
  ).length;
  const visibleRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter(
      (row) =>
        !needle ||
        row.stock_code.toLowerCase().includes(needle) ||
        row.description.toLowerCase().includes(needle),
    );
  }, [rows, search]);

  const relatedVouchers = useMemo(() => {
    const voucherMap = new Map<string, string>();
    for (const product of visibleRows) {
      const dateSources = product.sources.filter((src) =>
        matchesDateRange(src.received_on, dateFilter),
      );
      if (
        unallocatedOnly &&
        !dateSources.some((src) => (src.unmatched_pairs ?? 0) > 0)
      ) {
        continue;
      }
      for (const source of dateSources) {
        for (const allocation of source.allocations ?? []) {
          if (allocation.voucher_id && allocation.quantity_pairs > 0) {
            voucherMap.set(
              allocation.voucher_id,
              allocation.voucher_no || allocation.voucher_id,
            );
          }
        }
      }
    }
    return [...voucherMap.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [visibleRows, dateFilter, unallocatedOnly]);
  return (
    <div className="-mx-3.5 -mt-3 -mb-3 flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden bg-bg-base text-text-primary sm:-mx-4.5 sm:-mt-3.5 sm:-mb-3.5">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-3 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <Button
            size="sm"
            variant="ghost"
            aria-label="Back to receiving"
            onClick={onBack}
          >
            <ChevronLeftIcon className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-lg font-bold">Receiving allocations</h1>
            <p className="text-xs text-text-muted">{gate}</p>
          </div>
        </div>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
        <div>
          <p className="text-sm font-semibold text-text-primary">
            Allocation overview
          </p>
          <p className="text-xs text-text-muted">
            Review voucher assignments and unallocated goods for this gate.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-52">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-text-muted" />
            <Input
              size="sm"
              aria-label="Search products"
              placeholder="Search products..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className="pl-8"
            />
          </div>
          <TabDateFilter
            value={dateFilter}
            onChange={(value) => {
              setDateFilter(value);
              setPage(1);
            }}
          />
          <Button
            size="sm"
            variant={unallocatedOnly ? "primary" : "secondary"}
            aria-pressed={unallocatedOnly}
            onClick={() => {
              setUnallocatedOnly((value) => !value);
              setPage(1);
            }}
          >
            Unallocated ({unallocatedCount})
          </Button>
        </div>
      </div>
      {!query.isLoading && !query.isError && (
        <section
          aria-label="Related supplier vouchers"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 sm:px-6"
        >
          <span className="rounded bg-brand-subtle px-3 py-1.5 text-xs font-semibold text-brand">
            {dateFilter.preset === "today"
              ? "Today’s related vouchers"
              : "Related vouchers"}{" "}
            · {relatedVouchers.length}
          </span>
          {relatedVouchers.map(([id, number]) => (
            <Button
              key={id}
              size="sm"
              variant="ghost"
              disabled={!onOpenVoucher}
              onClick={() => {
                if (hasTextSelection()) return;
                onOpenVoucher?.(id);
              }}
              aria-label={`Open supplier voucher ${number}`}
              className="select-text font-mono"
            >
              {number}
            </Button>
          ))}
          {relatedVouchers.length === 0 && (
            <span className="text-xs text-text-muted">
              No matched supplier vouchers for these filters.
            </span>
          )}
        </section>
      )}
      {query.isError ? (
        <p role="alert" className="p-6 text-sm text-error">
          Could not load receiving allocations. Please go back and try again.
        </p>
      ) : (
        <ReceivingAllocationTable
          session={session}
          rows={visibleRows}
          loading={query.isLoading}
          page={page}
          onPageChange={setPage}
          dateFilter={dateFilter}
          unallocatedOnly={unallocatedOnly}
          onOpenVoucher={onOpenVoucher}
        />
      )}
    </div>
  );
}
