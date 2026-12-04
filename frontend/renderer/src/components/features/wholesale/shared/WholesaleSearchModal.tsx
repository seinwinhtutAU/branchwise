import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { cn } from "@renderer/lib/utils";
import { Pill } from "@renderer/components/ui/Pill";
import { IconButton } from "@renderer/components/ui/IconButton";
import { Spinner } from "@renderer/components/ui/Spinner";
import {
  SearchIcon,
  CloseIcon,
  UserIcon,
  FactoryIcon,
  InventoryIcon,
  ClipboardIcon,
  VoucherIcon,
  TruckIcon,
  WarehouseIcon,
} from "@renderer/components/ui/icons";
import { WHOLESALE_SEARCH_URL } from "@renderer/components/features/wholesale/shared/api";
import { WHOLESALE_QUERY_KEYS } from "@renderer/components/features/wholesale/shared/queryKeys";
import { type RecordKind } from "@renderer/components/features/wholesale/shared/RecordHost";

interface SearchResultItem {
  id: string;
  kind: RecordKind;
  title: string;
  subtitle: string;
  badge?: string;
  badgeVariant?: "default" | "brand" | "warning" | "success" | "error";
}

interface SearchResponseWire {
  items: SearchResultItem[];
}

export interface WholesaleSearchModalProps {
  session: Session;
  open: boolean;
  onClose: () => void;
  onSelect: (target: {
    kind: RecordKind;
    id: string;
    referenceNo?: string;
  }) => void;
}

export function WholesaleSearchModal({
  session,
  open,
  onClose,
  onSelect,
}: WholesaleSearchModalProps): React.JSX.Element | null {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const handle = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 180);
    return () => window.clearTimeout(handle);
  }, [query, open]);

  const searchQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.all, "search", debouncedQuery],
    queryFn: () =>
      fetchJson<SearchResponseWire>(
        `${WHOLESALE_SEARCH_URL}?q=${encodeURIComponent(debouncedQuery)}&limit=8`,
        session,
      ),
    staleTime: 10 * 1000,
    enabled: open,
  });

  // Focus input on open
  useEffect(() => {
    if (open) {
      setQuery("");
      setDebouncedQuery("");
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  const results: SearchResultItem[] = searchQuery.data?.items ?? [];

  function handleKeyDown(e: React.KeyboardEvent): void {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % Math.max(1, results.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex(
        (prev) => (prev - 1 + results.length) % Math.max(1, results.length),
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (results[selectedIndex]) {
        handleSelectItem(results[selectedIndex]);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  function handleSelectItem(item: SearchResultItem): void {
    onSelect({
      kind: item.kind,
      id: item.id,
      referenceNo: item.id,
    });
    onClose();
  }

  function renderKindIcon(kind: RecordKind): React.JSX.Element {
    switch (kind) {
      case "customer":
        return <UserIcon className="w-4 h-4 text-brand" />;
      case "supplier":
        return <FactoryIcon className="w-4 h-4 text-warning" />;
      case "product":
        return <InventoryIcon className="w-4 h-4 text-success" />;
      case "order":
        return <ClipboardIcon className="w-4 h-4 text-brand" />;
      case "voucher":
        return <VoucherIcon className="w-4 h-4 text-warning" />;
      case "shipment":
        return <TruckIcon className="w-4 h-4 text-brand" />;
      case "receiving":
        return <WarehouseIcon className="w-4 h-4 text-brand" />;
      default:
        return <SearchIcon className="w-4 h-4 text-text-muted" />;
    }
  }

  const isLoading = searchQuery.isLoading;

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 backdrop-blur-xs p-4 pt-[10vh] animate-in fade-in-50 duration-150"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-2xl rounded-2xl border border-border bg-bg-base shadow-2xl overflow-hidden flex flex-col max-h-[75vh]"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        {/* Search Input Bar */}
        <div className="flex items-center gap-3 border-b border-border px-4 py-3.5 bg-bg-raised/50">
          <SearchIcon className="w-5 h-5 text-text-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Search vouchers, suppliers, customers, products..."
            className="w-full bg-transparent text-sm font-medium text-text-primary placeholder:text-text-muted focus:outline-none"
          />
          {query && (
            <IconButton
              label="Clear search"
              variant="ghost"
              size="sm"
              onClick={() => {
                setQuery("");
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
            >
              <CloseIcon className="w-4 h-4" />
            </IconButton>
          )}
        </div>

        {/* Results List */}
        <div className="flex-1 overflow-y-auto p-2 divide-y divide-border/40">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center py-12 gap-2 text-xs text-text-muted">
              <Spinner className="w-5 h-5 text-brand" />
              <span>Loading wholesale data...</span>
            </div>
          ) : results.length === 0 ? (
            <div className="p-8 text-center text-xs text-text-muted">
              {query
                ? `No results found for "${query}"`
                : "Type a name, stock code, or voucher number to search"}
            </div>
          ) : (
            results.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <div
                  key={`${item.kind}-${item.id}-${idx}`}
                  onClick={() => handleSelectItem(item)}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={cn(
                    "flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl cursor-pointer transition-colors text-xs",
                    isSelected
                      ? "bg-brand/10 text-text-primary"
                      : "hover:bg-bg-subtle/50 text-text-secondary",
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-bg-subtle">
                      {renderKindIcon(item.kind)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-text-primary truncate">
                          {item.title}
                        </span>
                      </div>
                      <p className="text-[11px] text-text-muted truncate mt-0.5">
                        {item.subtitle}
                      </p>
                    </div>
                  </div>

                  {item.badge && (
                    <Pill
                      tone={
                        item.badgeVariant === "brand"
                          ? "brand"
                          : item.badgeVariant === "warning"
                            ? "warning"
                            : item.badgeVariant === "success"
                              ? "success"
                              : item.badgeVariant === "error"
                                ? "error"
                                : "neutral"
                      }
                      label={item.badge}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-border px-4 py-2 bg-bg-raised/30 text-[11px] text-text-muted">
          <span>
            {isLoading
              ? "Fetching data..."
              : `${results.length} result${results.length === 1 ? "" : "s"}`}
          </span>
          <span className="hidden sm:inline">Use Arrow keys to navigate, Enter to select, Esc to close</span>
        </div>
      </div>
    </div>
  );
}
