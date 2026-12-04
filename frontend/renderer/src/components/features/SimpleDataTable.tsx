import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  useReactTable,
  type ColumnDef,
  type PaginationState,
} from "@tanstack/react-table";
import "@renderer/lib/reactTable";
import type { Session } from "@renderer/lib/auth";
import { apiBaseUrl } from "@renderer/lib/auth";
import { useUrlQuery } from "@renderer/lib/queryClient";
import { useToast } from "@renderer/lib/useToast";
import { useSettled } from "@renderer/lib/useSettled";
import { cn } from "@renderer/lib/utils";
import { downloadCsv } from "@renderer/lib/csv";
import { downloadExcel } from "@renderer/lib/excel";
import {
  distinctValues,
  inDateRange,
  matchesSearch,
} from "@renderer/lib/filters";
import { Button } from "@renderer/components/ui/Button";
import { RefreshButton } from "@renderer/components/ui/RefreshButton";
import { EmptyState } from "@renderer/components/ui/EmptyState";
import { Input } from "@renderer/components/ui/Input";
import { DateInput } from "@renderer/components/ui/DateInput";
import { Select } from "@renderer/components/ui/Select";
import { TableSkeleton } from "@renderer/components/ui/Skeleton";
import {
  TableContainer,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
} from "@renderer/components/ui/Table";
import { Pagination } from "@renderer/components/ui/Pagination";
import {
  DownloadIcon,
  OverviewIcon,
  SearchIcon,
} from "@renderer/components/ui/icons";
import {
  ExportDateRangeDialog,
  type ExportOptions,
} from "@renderer/components/features/ExportDateRangeDialog";
import { CopyButton } from "@renderer/components/ui/CopyButton";
import { InfoLabel } from "@renderer/components/ui/InfoTooltip";
import { ColumnHeaderFilter } from "@renderer/components/ui/ColumnHeaderFilter";
import { useStickyAbove } from "@renderer/lib/useStickyAbove";
import { getColumnDescription } from "@renderer/lib/columnDescriptions";

export interface DataTableColumn<T> {
  key: keyof T;
  label: string;
  /** Short plain-language explanation shown from the column's info icon. */
  description?: string;
  align?: "right";
  format?: (value: T[keyof T]) => string;
  /** If true, renders the cell value in a monospace font with a copy-to-clipboard button. */
  copyable?: boolean;
  /** Optional Excel-style filter opened from the column header. */
  columnFilter?: {
    type: "text" | "number";
    serverParam?: string;
    minParam?: string;
    maxParam?: string;
    placeholder?: string;
    presets?: { label: string; value: string }[];
  };
}

export type DataTableFilter<T> =
  | {
      type: "search";
      keys: (keyof T)[];
      placeholder?: string;
      /** serverPaged only — the query param this search is sent as (see Props.serverPaged). */
      serverParam?: string;
    }
  | {
      type: "select";
      key: keyof T;
      label: string;
      options?: string[];
      /** serverPaged only — the query param this filter is sent as (see Props.serverPaged). */
      serverParam?: string;
    }
  | {
      type: "dateRange";
      key: keyof T;
      label: string;
      /**
       * When set, the date range is sent to the server as these query param
       * names (e.g. `{ from: 'date_from', to: 'date_to' }`) instead of only
       * filtering client-side — for endpoints whose backing table grows
       * without bound (sales, purchases), so the browser isn't asked to load
       * the entire history on every visit.
       */
      serverParam?: { from: string; to: string };
    };

interface ServerPage<T> {
  rows: T[];
  total: number;
  facets?: Record<string, string[]>;
}

interface Props<T extends object> {
  session: Session;
  endpoint: string;
  title: string;
  description: string;
  icon?: ReactNode;
  columns: DataTableColumn<T>[];
  filters?: DataTableFilter<T>[];
  rowKey: (row: T, index: number) => string;
  emptyTitle: string;
  emptyDescription: string;
  /**
   * Pre-fills the dateRange filter's "from" field on first load, for endpoints that
   * default to a recent window server-side when no date_from is sent (see the
   * `serverParam` doc on DataTableFilter). Purely a starting point — the user can still
   * clear or widen it same as any other filter value.
   */
  defaultWindowDays?: number;
  /**
   * Fetches and paginates one page of rows at a time from the server (endpoint must
   * return `{ rows, total }` and accept `page`/`page_size`, plus every filter's
   * `serverParam`, and an `export=true` override for CSV/Excel that ignores paging) —
   * instead of the default, which loads the whole result set once and pages/filters it
   * in memory. Turn this on only for a backing table that grows without bound (sales,
   * purchases); a small one (like Inventory's latest-snapshot table) is already cheap
   * enough that the default is simpler and just as fast.
   */
  serverPaged?: boolean;
  /**
   * Set false to skip the title/description heading entirely — for a caller that
   * already shows its own heading just above (e.g. a tabbed page whose tab label
   * already says what this table is), so the two don't repeat each other. `title`/
   * `description` are still used for the CSV/Excel filename and the error-toast label
   * either way. Defaults true.
   */
  showHeading?: boolean;
  /**
   * Set false to skip just the title line (keeping the description and the action
   * row) — for a caller whose tab label already names this table but whose
   * `description` still adds something the tab label doesn't say. Ignored when
   * `showHeading` is false. Defaults true.
   */
  showTitle?: boolean;
  /**
   * Optional active branch filter passed from the left navigation.
   * When provided, server-paged and non-server-paged requests filter by this branch,
   * without rendering an in-page branch filter dropdown.
   */
  branchFilter?: string;
  /**
   * Optional full list of branch names for the download/export dialog picker.
   */
  branchOptions?: string[];
  headerAddon?: ReactNode;
}

const PAGE_SIZE = 20;
const FILTER_SETTLE_MS = 400;
// A stable reference for "no data yet" so the table's `data` prop doesn't get a fresh
// array identity — and therefore a needless row-model recompute — on every render.
const EMPTY_ROWS: never[] = [];

type ColumnFilterValue = {
  value?: string;
  min?: string;
  max?: string;
};

function defaultFormat(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") {
    return value.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  return String(value);
}

function toCsvValue(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

// Matches the backend's own "date_from = today - (days - 1)" so the pre-filled date
// picker reflects exactly what an unfiltered request would already return.
function daysAgoIso(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - (days - 1));
  return date.toISOString().slice(0, 10);
}

export function SimpleDataTable<T extends object>({
  session,
  endpoint,
  title,
  description,
  icon,
  columns,
  filters,
  rowKey,
  emptyTitle,
  emptyDescription,
  defaultWindowDays,
  serverPaged,
  showHeading = true,
  showTitle = true,
  branchFilter: branchFilterProp,
  branchOptions: branchOptionsProp,
  headerAddon,
}: Props<T>): React.JSX.Element {
  const showToast = useToast();
  const { aboveRef, containerStyle } = useStickyAbove();

  const [search, setSearch] = useState("");
  const [selectValues, setSelectValues] = useState<Record<string, string>>({});
  const [columnFilterValues, setColumnFilterValues] = useState<
    Record<string, ColumnFilterValue>
  >({});
  const [dateFrom, setDateFrom] = useState(() =>
    defaultWindowDays ? daysAgoIso(defaultWindowDays) : "",
  );
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState<"csv" | "excel" | null>(null);
  const [exportFormat, setExportFormat] = useState<"csv" | "excel" | null>(
    null,
  );

  const dateRangeFilter = filters?.find((f) => f.type === "dateRange");
  const dateServerParam =
    dateRangeFilter?.type === "dateRange"
      ? dateRangeFilter.serverParam
      : undefined;
  const searchFilter = filters?.find((f) => f.type === "search");
  const searchServerParam =
    searchFilter?.type === "search" ? searchFilter.serverParam : undefined;
  const selectFilters = useMemo(
    () =>
      (filters ?? []).filter(
        (f): f is Extract<DataTableFilter<T>, { type: "select" }> =>
          f.type === "select",
      ),
    [filters],
  );

  const branchFilter = useMemo(
    () =>
      selectFilters.find(
        (f) =>
          String(f.key).toLowerCase() === "branch" ||
          f.label.toLowerCase() === "branch",
      ),
    [selectFilters],
  );

  // Settled (debounced) versions of the free-typed filters — see useSettled. Only
  // matters for serverPaged, where these feed the fetch URL; harmless to compute either
  // way since a value nobody reads costs nothing.
  const settledSearch = useSettled(search, FILTER_SETTLE_MS);
  const settledDateFrom = useSettled(dateFrom, FILTER_SETTLE_MS);
  const settledDateTo = useSettled(dateTo, FILTER_SETTLE_MS);
  const settledColumnFilters = useSettled(
    JSON.stringify(columnFilterValues),
    FILTER_SETTLE_MS,
  );
  const settledColumnFilterValues = useMemo<Record<string, ColumnFilterValue>>(() => {
    try {
      return JSON.parse(settledColumnFilters) as Record<string, ColumnFilterValue>;
    } catch {
      return {};
    }
  }, [settledColumnFilters]);

  function setColumnFilter(key: string, value: ColumnFilterValue): void {
    setColumnFilterValues((previous) => ({ ...previous, [key]: value }));
  }

  function appendColumnFilterParams(
    params: URLSearchParams,
    values: Record<string, ColumnFilterValue>,
  ): void {
    for (const column of columns) {
      const filter = column.columnFilter;
      if (!filter) continue;
      const value = values[String(column.key)];
      if (!value) continue;
      if (filter.type === "text" && value.value) {
        params.set(filter.serverParam ?? String(column.key), value.value);
      }
      if (filter.type === "number") {
        if (value.min) {
          params.set(filter.minParam ?? `${String(column.key)}_min`, value.min);
        }
        if (value.max) {
          params.set(filter.maxParam ?? `${String(column.key)}_max`, value.max);
        }
      }
    }
  }

  function buildServerParams(extra?: Record<string, string>): URLSearchParams {
    const params = new URLSearchParams();
    if (dateServerParam) {
      if (settledDateFrom) params.set(dateServerParam.from, settledDateFrom);
      if (settledDateTo) params.set(dateServerParam.to, settledDateTo);
    }
    if (searchServerParam && settledSearch)
      params.set(searchServerParam, settledSearch);
    if (branchFilterProp) {
      params.set("branch", branchFilterProp);
    }
    if (filters) {
      for (const filter of filters) {
        if (filter.type !== "select" || !filter.serverParam) continue;
        const value = selectValues[String(filter.key)];
        if (value) params.set(filter.serverParam, value);
      }
    }
    appendColumnFilterParams(params, settledColumnFilterValues);
    if (extra)
      for (const [key, value] of Object.entries(extra)) params.set(key, value);
    return params;
  }

  // The server-side date range is part of the URL and therefore part of the cache key;
  // the search box and the select filters are not (in the default, non-serverPaged
  // mode) because they narrow the rows this component already has without going back to
  // the server.
  let url = `${apiBaseUrl}${endpoint}`;
  if (serverPaged) {
    const params = buildServerParams({
      page: String(page),
      page_size: String(PAGE_SIZE),
    });
    url += `?${params.toString()}`;
  } else {
    const params = new URLSearchParams();
    if (dateServerParam) {
      if (dateFrom) params.set(dateServerParam.from, dateFrom);
      if (dateTo) params.set(dateServerParam.to, dateTo);
    }
    if (branchFilterProp) {
      params.set("branch", branchFilterProp);
    }
    const query = params.toString();
    if (query) url += `?${query}`;
  }
  const {
    data: fetched,
    isRefreshing,
    failed,
    reload,
  } = useUrlQuery<T[] | ServerPage<T>>(url, session, title.toLowerCase());
  const data = fetched ?? null;
  const rows =
    data === null
      ? null
      : serverPaged
        ? (data as ServerPage<T>).rows
        : (data as T[]);
  const total = serverPaged
    ? ((data as ServerPage<T> | null)?.total ?? 0)
    : null;

  const branchOptions = useMemo(() => {
    if (branchOptionsProp && branchOptionsProp.length > 0) {
      return branchOptionsProp;
    }
    if (!branchFilter) return undefined;
    return (
      branchFilter.options ??
      (rows ? distinctValues(rows, branchFilter.key) : [])
    );
  }, [branchOptionsProp, branchFilter, rows]);

  const activeBranch =
    branchFilterProp !== undefined
      ? branchFilterProp
      : branchFilter
        ? (selectValues[String(branchFilter.key)] ?? "")
        : "";

  const hasExportDialog = Boolean(
    dateServerParam ||
    (branchOptions && branchOptions.length > 0) ||
    branchFilterProp !== undefined ||
    branchFilter,
  );

  // Resets to page 1 whenever a settled filter changes — otherwise narrowing the result
  // set can strand the user on a now-empty page.
  const serializedSelectValues = JSON.stringify(selectValues);
  const serializedColumnFilterValues = JSON.stringify(columnFilterValues);
  useEffect(() => {
    if (serverPaged) setPage(1);
    else setClientPageIndex(0);
  }, [
    serverPaged,
    settledSearch,
    settledDateFrom,
    settledDateTo,
    serializedSelectValues,
    settledColumnFilters,
    serializedColumnFilterValues,
    branchFilterProp,
  ]);

  const hasActiveFilters =
    search !== "" ||
    dateFrom !== "" ||
    dateTo !== "" ||
    Object.values(selectValues).some(Boolean) ||
    Object.values(columnFilterValues).some(
      (value) => Boolean(value.value || value.min || value.max),
    );

  function clearFilters(): void {
    setSearch("");
    setDateFrom("");
    setDateTo("");
    setSelectValues({});
    setColumnFilterValues({});
  }

  // Only used in the default (non-serverPaged) mode — serverPaged rows are already
  // exactly one filtered, paginated page as the backend sent them.
  const filteredRows = useMemo(() => {
    if (serverPaged) return rows;
    if (!rows) return null;
    let result = rows;
    if (branchFilterProp && !serverPaged) {
      result = result.filter((row) => {
        const rowVal = String(
          (row as Record<string, unknown>)["Branch"] ??
            (row as Record<string, unknown>)["branch"] ??
            (row as Record<string, unknown>)["branch_name"] ??
            "",
        );
        return !branchFilterProp || rowVal === branchFilterProp;
      });
    }
    if (!filters || filters.length === 0) return result;
    return result.filter((row) =>
      filters.every((filter) => {
        if (filter.type === "search") {
          return (
            !search ||
            filter.keys.some((key) => matchesSearch(row[key], search))
          );
        }
        if (filter.type === "select") {
          const selected = selectValues[String(filter.key)];
          return !selected || String(row[filter.key] ?? "") === selected;
        }
        return inDateRange(row[filter.key], { from: dateFrom, to: dateTo });
      }),
    );
  }, [
    rows,
    filters,
    search,
    selectValues,
    dateFrom,
    dateTo,
    serverPaged,
    branchFilterProp,
  ]);

  // Column defs, built once from the caller's plain DataTableColumn list — `meta.align`
  // is what the header/cell renderers below read instead of re-deriving it from `col`.
  const tableColumns = useMemo<ColumnDef<T, unknown>[]>(
    () =>
      columns.map((col) => ({
        id: String(col.key),
        accessorFn: (row: T) => row[col.key],
        header: () => {
          const filter = col.columnFilter;
          const description =
            col.description ?? getColumnDescription(col.key, col.label);
          if (!filter) {
            return <InfoLabel description={description}>{col.label}</InfoLabel>;
          }
          const current = columnFilterValues[String(col.key)] ?? {};
          const isActive = Boolean(current.value || current.min || current.max);
          return (
            <ColumnHeaderFilter
              label={<InfoLabel description={description}>{col.label}</InfoLabel>}
              isActive={isActive}
              align={col.align === "right" ? "right" : "left"}
            >
              {(close) => (
                <div className="flex flex-col gap-2">
                  {filter.type === "text" ? (
                    <Input
                      autoFocus
                      size="sm"
                      placeholder={
                        filter.placeholder ?? `Filter ${col.label.toLowerCase()}`
                      }
                      value={current.value ?? ""}
                      onChange={(event) =>
                        setColumnFilter(String(col.key), {
                          ...current,
                          value: event.target.value,
                        })
                      }
                    />
                  ) : (
                    <>
                      {filter.presets && filter.presets.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {filter.presets.map((preset) => (
                            <button
                              key={preset.value}
                              type="button"
                              className="rounded border border-border px-2 py-1 text-[11px] text-text-secondary hover:bg-bg-subtle"
                              onClick={() => {
                                setColumnFilter(String(col.key), {
                                  ...current,
                                  min: preset.value,
                                });
                                close();
                              }}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      )}
                      <label className="flex items-center gap-2 whitespace-nowrap">
                        <span className="w-16 text-text-muted">Minimum</span>
                        <Input
                          autoFocus
                          size="sm"
                          type="number"
                          min="0"
                          value={current.min ?? ""}
                          onChange={(event) =>
                            setColumnFilter(String(col.key), {
                              ...current,
                              min: event.target.value,
                            })
                          }
                        />
                      </label>
                      <label className="flex items-center gap-2 whitespace-nowrap">
                        <span className="w-16 text-text-muted">Maximum</span>
                        <Input
                          size="sm"
                          type="number"
                          min="0"
                          value={current.max ?? ""}
                          onChange={(event) =>
                            setColumnFilter(String(col.key), {
                              ...current,
                              max: event.target.value,
                            })
                          }
                        />
                      </label>
                    </>
                  )}
                  <div className="flex justify-between gap-2 border-t border-border pt-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => {
                        setColumnFilter(String(col.key), {});
                        close();
                      }}
                    >
                      Clear
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={close}
                    >
                      Apply
                    </Button>
                  </div>
                </div>
              )}
            </ColumnHeaderFilter>
          );
        },
        cell: col.copyable
          ? (info) => {
              const val = info.getValue();
              const str =
                val === null || val === undefined || val === ""
                  ? ""
                  : String(val);
              if (!str) return <span className="text-text-muted">—</span>;
              return (
                <div className="flex items-center gap-1 whitespace-nowrap">
                  <span className="font-mono text-xs font-semibold text-brand">
                    {str}
                  </span>
                  <CopyButton value={str} what={col.label.toLowerCase()} />
                </div>
              );
            }
          : (info) =>
              (col.format ?? defaultFormat)(info.getValue() as T[keyof T]),
        meta: { align: col.align },
      })),
    [columns, columnFilterValues],
  );

  // Client-paginated mode's own page state — the server-paged case reuses `page`/setPage
  // above instead, since there the server (not this table) already did the paging.
  const [clientPageIndex, setClientPageIndex] = useState(0);
  const pagination: PaginationState = serverPaged
    ? { pageIndex: page - 1, pageSize: PAGE_SIZE }
    : { pageIndex: clientPageIndex, pageSize: PAGE_SIZE };

  const table = useReactTable({
    data: (serverPaged ? rows : filteredRows) ?? EMPTY_ROWS,
    columns: tableColumns,
    state: { pagination },
    onPaginationChange: (updater) => {
      const next =
        typeof updater === "function" ? updater(pagination) : updater;
      if (serverPaged) setPage(next.pageIndex + 1);
      else setClientPageIndex(next.pageIndex);
    },
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: serverPaged ? undefined : getPaginationRowModel(),
    manualPagination: serverPaged,
    pageCount: serverPaged
      ? Math.max(1, Math.ceil((total ?? 0) / PAGE_SIZE))
      : undefined,
  });

  const totalPages = serverPaged
    ? Math.max(1, Math.ceil((total ?? 0) / PAGE_SIZE))
    : table.getPageCount();
  const renderedRows = table.getRowModel().rows;
  const currentPage = serverPaged ? page : clientPageIndex + 1;
  const totalItems = serverPaged ? (total ?? 0) : (filteredRows?.length ?? 0);
  const setCurrentPage = serverPaged
    ? setPage
    : (p: number) => setClientPageIndex(p - 1);

  // Jumps back to page 1 whenever the filtered set changes underneath us — otherwise a
  // filter change can strand the user on a now-empty page.
  useEffect(() => {
    if (!serverPaged) setClientPageIndex(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredRows]);

  // Snaps back to the last real page if a background refresh shrinks the result set out
  // from under the page the user is sitting on.
  useEffect(() => {
    if (serverPaged && page > totalPages) setPage(totalPages);
  }, [serverPaged, page, totalPages]);

  function csvRows(source: T[]): string[][] {
    return source.map((row) => columns.map((col) => toCsvValue(row[col.key])));
  }

  function makeExportFilename(
    ext: "csv" | "xlsx",
    exportOptions?: ExportOptions,
  ): string {
    const parts = [slugify(title)];
    if (exportOptions?.branch) {
      parts.push(slugify(exportOptions.branch));
    }
    if (exportOptions?.from && exportOptions?.to) {
      parts.push(`${exportOptions.from}_to_${exportOptions.to}`);
    }
    return `${parts.join("_")}.${ext}`;
  }

  function getRowsForClientExport(
    allRows: T[],
    exportOptions?: ExportOptions,
  ): T[] {
    let result = allRows;
    if (exportOptions?.branch) {
      result = result.filter((r) => {
        if (branchFilter)
          return String(r[branchFilter.key]) === exportOptions.branch;
        const rowVal = String(
          (r as Record<string, unknown>)["Branch"] ??
            (r as Record<string, unknown>)["branch"] ??
            (r as Record<string, unknown>)["branch_name"] ??
            "",
        );
        return rowVal === exportOptions.branch;
      });
    }
    if (dateRangeFilter && exportOptions?.from && exportOptions?.to) {
      result = result.filter((r) =>
        inDateRange(r[dateRangeFilter.key] as unknown, {
          from: exportOptions.from!,
          to: exportOptions.to!,
        }),
      );
    }
    return result;
  }

  async function fetchAllForExport(
    exportOptions?: ExportOptions,
  ): Promise<T[] | null> {
    const params = new URLSearchParams({ export: "true" });
    if (exportOptions) {
      if (exportOptions.branch) {
        params.set(branchFilter?.serverParam ?? "branch", exportOptions.branch);
      }
      if (dateServerParam && exportOptions.from && exportOptions.to) {
        params.set(dateServerParam.from, exportOptions.from);
        params.set(dateServerParam.to, exportOptions.to);
      }
    } else {
      buildServerParams({ export: "true" }).forEach((val, key) =>
        params.set(key, val),
      );
    }
    if (exportOptions) {
      appendColumnFilterParams(params, settledColumnFilterValues);
    }
    try {
      const response = await fetch(
        `${apiBaseUrl}${endpoint}?${params.toString()}`,
        {
          headers: { Authorization: `Bearer ${session.access_token}` },
        },
      );
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as ServerPage<T> | T[];
      return Array.isArray(body) ? body : body.rows;
    } catch {
      showToast(
        "error",
        "Could not prepare export. Please check your connection and try again.",
      );
      return null;
    }
  }

  async function handleDownloadCsv(
    exportOptions?: ExportOptions,
  ): Promise<void> {
    if (serverPaged) {
      if (totalItems === 0 && !exportOptions) return;
      setExporting("csv");
      const allRows = await fetchAllForExport(exportOptions);
      setExporting(null);
      if (!allRows) return;
      downloadCsv(
        makeExportFilename("csv", exportOptions),
        columns.map((col) => col.label),
        csvRows(allRows),
      );
      return;
    }
    const sourceRows = exportOptions
      ? getRowsForClientExport(rows ?? [], exportOptions)
      : (filteredRows ?? []);
    if (!sourceRows || sourceRows.length === 0) return;
    downloadCsv(
      makeExportFilename("csv", exportOptions),
      columns.map((col) => col.label),
      csvRows(sourceRows),
    );
  }

  async function handleDownloadExcel(
    exportOptions?: ExportOptions,
  ): Promise<void> {
    if (serverPaged) {
      if (totalItems === 0 && !exportOptions) return;
      setExporting("excel");
      const allRows = await fetchAllForExport(exportOptions);
      setExporting(null);
      if (!allRows) return;
      downloadExcel(
        makeExportFilename("xlsx", exportOptions),
        title,
        columns.map((col) => col.label),
        csvRows(allRows),
      );
      return;
    }
    const sourceRows = exportOptions
      ? getRowsForClientExport(rows ?? [], exportOptions)
      : (filteredRows ?? []);
    if (!sourceRows || sourceRows.length === 0) return;
    downloadExcel(
      makeExportFilename("xlsx", exportOptions),
      title,
      columns.map((col) => col.label),
      csvRows(sourceRows),
    );
  }

  const actionButtons = (
    <div className="flex items-center gap-2">
      <Button
        variant="secondary"
        size="sm"
        onClick={() =>
          hasExportDialog ? setExportFormat("csv") : void handleDownloadCsv()
        }
        disabled={
          hasExportDialog
            ? rows === null
            : serverPaged
              ? totalItems === 0
              : !filteredRows || filteredRows.length === 0
        }
        loading={exporting === "csv"}
      >
        <DownloadIcon className="w-4 h-4" />
        CSV
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={() =>
          hasExportDialog
            ? setExportFormat("excel")
            : void handleDownloadExcel()
        }
        disabled={
          hasExportDialog
            ? rows === null
            : serverPaged
              ? totalItems === 0
              : !filteredRows || filteredRows.length === 0
        }
        loading={exporting === "excel"}
      >
        <DownloadIcon className="w-4 h-4" />
        Excel
      </Button>
      <RefreshButton onClick={reload} refreshing={isRefreshing} />
    </div>
  );

  const hasTitle = Boolean(showHeading && showTitle && title);
  const hasAnyFilter = Boolean(
    searchFilter || selectFilters.length > 0 || dateRangeFilter,
  );

  const filterControls = (
    <>
      {searchFilter && (
        <div className="w-48 sm:w-56 max-w-full">
          <Input
            size="sm"
            placeholder={searchFilter.placeholder || "Search…"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            startIcon={<SearchIcon className="w-3.5 h-3.5" />}
            className="h-8 text-xs"
          />
        </div>
      )}

      {selectFilters.map((filter) => {
        const serverFacets = (data as ServerPage<T> | null)?.facets;
        const options =
          filter.options ??
          serverFacets?.[String(filter.key)] ??
          (rows ? distinctValues(rows, filter.key) : []);
        if (options.length <= 1 && !filter.options) return null;
        const val = selectValues[String(filter.key)] ?? "";
        const pluralLabel =
          filter.label.endsWith("h") ||
          filter.label.endsWith("s") ||
          filter.label.endsWith("x")
            ? `${filter.label}es`
            : `${filter.label}s`;
        return (
          <div key={String(filter.key)} className="w-36 max-w-full">
            <Select
              size="sm"
              value={val}
              onChange={(e) =>
                setSelectValues((prev) => ({
                  ...prev,
                  [String(filter.key)]: e.target.value,
                }))
              }
              className="h-8 text-xs"
            >
              <option value="">All {pluralLabel}</option>
              {options.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </Select>
          </div>
        );
      })}

      {dateRangeFilter && (
        <div className="flex items-center gap-1.5 text-xs text-text-muted">
          <span className="font-medium select-none">From</span>
          <div className="w-36">
            <DateInput
              size="sm"
              placeholder="YYYY-MM-DD"
              value={dateFrom}
              onChange={setDateFrom}
            />
          </div>
          <span className="font-medium select-none">To</span>
          <div className="w-36">
            <DateInput
              size="sm"
              placeholder="YYYY-MM-DD"
              value={dateTo}
              onChange={setDateTo}
            />
          </div>
        </div>
      )}

      {hasActiveFilters && (
        <Button
          variant="ghost"
          size="sm"
          onClick={clearFilters}
          className="text-xs h-8 px-2 text-text-muted hover:text-error transition-colors"
        >
          Clear
        </Button>
      )}
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col" style={containerStyle}>
      {exportFormat && hasExportDialog && (
        <ExportDateRangeDialog
          session={session}
          boundsEndpoint={
            dateServerParam ? `${endpoint}/date-bounds` : undefined
          }
          format={exportFormat}
          title={title}
          branchOptions={branchOptions}
          initialBranch={activeBranch}
          showDateRange={Boolean(dateServerParam)}
          onClose={() => setExportFormat(null)}
          onConfirm={(options) => {
            const format = exportFormat;
            setExportFormat(null);
            if (format === "csv") void handleDownloadCsv(options);
            else void handleDownloadExcel(options);
          }}
        />
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border bg-bg-base shadow-xs">
        <div
          ref={aboveRef}
          className={cn(
            "sticky top-14 z-30 shrink-0 border-b border-border bg-bg-base px-4 py-2.5 lg:top-0",
            (hasTitle || headerAddon) && "space-y-2.5",
          )}
        >
          {hasTitle ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  {icon && (
                    <div className="shrink-0 flex items-center">{icon}</div>
                  )}
                  <h2 className="text-base font-semibold text-text-primary tracking-tight mr-1">
                    {title}
                  </h2>
                  {description && (
                    <span className="text-xs text-text-muted hidden sm:inline">
                      {description}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {actionButtons}
                </div>
              </div>

              {headerAddon && <div>{headerAddon}</div>}

              {hasAnyFilter && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border/60">
                  {filterControls}
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
                {headerAddon}
                {filterControls}
              </div>

              <div className="flex items-center gap-2 shrink-0 ml-auto">
                {actionButtons}
              </div>
            </div>
          )}
        </div>

        {rows === null && !failed && (
          <TableSkeleton rows={6} cols={columns.length + 1} />
        )}

        {rows === null && failed && (
          <EmptyState
            icon={icon ?? <OverviewIcon className="w-5 h-5 text-text-muted" />}
            title={`Couldn't load ${title.toLowerCase()}`}
            description="Could not connect to the system. Please check your internet connection and try again."
            action={
              <Button variant="secondary" size="sm" onClick={reload}>
                Try again
              </Button>
            }
          />
        )}

        {rows !== null && totalItems === 0 && !hasActiveFilters && (
          <EmptyState
            icon={icon ?? <OverviewIcon className="w-5 h-5 text-text-muted" />}
            title={emptyTitle}
            description={emptyDescription}
          />
        )}

        {rows !== null && totalItems === 0 && hasActiveFilters && (
          <EmptyState
            icon={icon ?? <OverviewIcon className="w-5 h-5 text-text-muted" />}
            title="No rows match your filters"
            description="Try widening the date range or clearing a filter."
            action={
              <Button variant="secondary" size="sm" onClick={clearFilters}>
                Clear filters
              </Button>
            }
          />
        )}

        {rows !== null && totalItems > 0 && (
          <>
            <TableContainer
              className="min-h-0 flex-1 overflow-y-auto rounded-none border-0"
            >
              <Thead className="top-0">
                {table.getHeaderGroups().map((headerGroup) => (
                  <Tr key={headerGroup.id}>
                    <Th className="w-10 sm:w-12 text-center text-text-muted font-normal select-none">
                      #
                    </Th>
                    {headerGroup.headers.map((header) => {
                      const align = header.column.columnDef.meta?.align;
                      return (
                        <Th
                          key={header.id}
                          className={
                            align === "right" ? "text-right" : undefined
                          }
                        >
                          {header.isPlaceholder
                            ? null
                            : flexRender(
                                header.column.columnDef.header,
                                header.getContext(),
                              )}
                        </Th>
                      );
                    })}
                  </Tr>
                ))}
              </Thead>
              <Tbody>
                {renderedRows.map((row, idx) => (
                  <Tr key={rowKey(row.original, row.index)}>
                    <Td className="text-center text-xs font-mono text-text-muted tabular-nums select-none">
                      {(currentPage - 1) * PAGE_SIZE + idx + 1}
                    </Td>
                    {row.getVisibleCells().map((cell) => (
                      <Td
                        key={cell.id}
                        className={cn(
                          "whitespace-nowrap",
                          cell.column.columnDef.meta?.align === "right" &&
                            "text-right tabular-nums",
                        )}
                      >
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext(),
                        )}
                      </Td>
                    ))}
                  </Tr>
                ))}
              </Tbody>
            </TableContainer>

            <div className="shrink-0 border-t border-border bg-bg-base">
              <Pagination
                page={currentPage}
                totalPages={totalPages}
                totalItems={totalItems}
                pageSize={PAGE_SIZE}
                onPageChange={setCurrentPage}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default SimpleDataTable;
