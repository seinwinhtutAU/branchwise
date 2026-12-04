import React, { useMemo } from "react";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { PencilIcon, PlusIcon } from "@renderer/components/ui/icons";
import { SuggestInput, type SuggestionEntry } from "./formFields";
import { NamedInput } from "./NamedInput";
import { ProductGroupPicker } from "./ProductGroupPicker";
import { useNameList, useProduct, useProducts } from "../masterData/masterData";

export interface ProductLinePopupProps {
  stockCode: string;
  displayCode?: string;
  selectedGroups: string[];
  description: string;
  supplierName?: string;
  showSupplier?: boolean;
  /** Disable swapping the underlying stock_code (e.g. on Customer delivery lines); Display code & Group remain selectable. */
  allowProductSelect?: boolean;
  onStockCodeChange: (code: string) => void;
  onDisplayCodeChange?: (code: string) => void;
  onGroupsChange: (groups: string[]) => void;
  onSupplierChange?: (supplier: string) => void;
  onAddProduct?: (initialCode: string) => void;
  onEditProduct?: (stockCode: string) => void;
}

/**
 * Dedicated popup editor for a product line in Wholesale order and voucher tables.
 * Starts with a single product search input (by stock code or description) + Add product modal trigger;
 * once a product is selected, reveals alias switcher, groups, description, optional supplier, and Edit product.
 */
export function ProductLinePopup({
  stockCode,
  displayCode,
  selectedGroups,
  description,
  supplierName,
  showSupplier = false,
  allowProductSelect = true,
  onStockCodeChange,
  onDisplayCodeChange,
  onGroupsChange,
  onSupplierChange,
  onAddProduct,
  onEditProduct,
}: ProductLinePopupProps): React.JSX.Element {
  const products = useProducts();
  const globalProductGroups = useNameList("productGroups");
  const product = useProduct(stockCode);

  const productSuggestions = useMemo<SuggestionEntry[]>(() => {
    const out: SuggestionEntry[] = [];
    const seen = new Set<string>();
    for (const entry of products) {
      const codes = [entry.stock_code, ...(entry.stock_aliases ?? [])].filter(
        Boolean,
      );
      const searchText = [
        entry.stock_code,
        ...(entry.stock_aliases ?? []),
        entry.description ?? "",
      ]
        .filter(Boolean)
        .join(" ");
      for (const code of codes) {
        const key = code.trim().toUpperCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({
          value: key,
          searchText,
          label: (
            <span className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 font-mono font-semibold text-text-primary">
                {key}
              </span>
              {entry.description && (
                <span className="truncate text-xs text-text-muted">
                  {entry.description}
                </span>
              )}
            </span>
          ),
        });
      }
    }
    return out;
  }, [products]);

  const productCodes = useMemo(() => {
    if (!product) return stockCode ? [stockCode] : [];
    return Array.from(
      new Set(
        [product.stock_code, ...(product.stock_aliases ?? [])].filter(Boolean),
      ),
    );
  }, [product, stockCode]);

  const productGroups = useMemo(() => {
    const SUGGESTED_GROUPS = ["Man", "Lady", "Child", "Other"];
    return Array.from(
      new Map(
        [
          ...SUGGESTED_GROUPS,
          ...globalProductGroups,
          ...(product?.product_groups ?? []),
          ...selectedGroups,
        ]
          .filter(Boolean)
          .map((g) => [g.trim().toLowerCase(), g.trim()]),
      ).values(),
    );
  }, [globalProductGroups, product?.product_groups, selectedGroups]);

  const activeCode = displayCode || stockCode;
  const displayDescription = product?.description || description;

  return (
    <div className="flex flex-col gap-3">
      <div className="space-y-3">
        <div className="space-y-1.5">
          {allowProductSelect ? (
            <SuggestInput
              label="Product"
              placeholder="Search by stock code or description"
              suggestions={productSuggestions}
              value={activeCode}
              onChange={(code) => onStockCodeChange(code.toUpperCase())}
              className="font-mono font-bold uppercase tracking-wide placeholder:normal-case placeholder:font-normal placeholder:font-sans"
            />
          ) : (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-text-muted">
                Product
              </div>
              <div className="rounded-md border border-border/70 bg-bg-subtle/50 px-2.5 py-1.5 font-mono text-xs font-bold uppercase tracking-wide text-text-primary">
                {product?.stock_code || stockCode || "—"}
              </div>
            </div>
          )}

          {product && productCodes.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-[11px] font-medium text-text-muted">
                Display code:
              </span>
              {productCodes.map((code) => {
                const selected =
                  activeCode.trim().toUpperCase() === code.trim().toUpperCase();
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => (onDisplayCodeChange ?? onStockCodeChange)(code)}
                    className={cn(
                      "inline-flex cursor-pointer items-center rounded-md border px-2 py-0.5 font-mono text-xs font-semibold transition-colors",
                      selected
                        ? "border-brand/60 bg-brand-subtle text-brand shadow-2xs"
                        : "border-border/80 bg-bg-base text-text-secondary hover:border-brand/40 hover:bg-bg-subtle",
                    )}
                  >
                    {code}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {product && (
          <>
            <ProductGroupPicker
              groups={productGroups}
              values={selectedGroups}
              onChange={onGroupsChange}
            />

            <div className="grid gap-2.5">
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-text-muted">
                  Description
                </div>
                <div className="rounded-md border border-border/70 bg-bg-subtle/50 px-2.5 py-1.5 text-xs text-text-primary">
                  {displayDescription || (
                    <span className="text-text-muted">No description</span>
                  )}
                </div>
              </div>

              {showSupplier && onSupplierChange && (
                <NamedInput
                  list="suppliers"
                  noun="supplier"
                  label="Supplier (optional)"
                  value={supplierName ?? ""}
                  confirmOnClose={false}
                  onChange={onSupplierChange}
                  placeholder="Choose or type a supplier"
                />
              )}
            </div>
          </>
        )}
      </div>

      {(onAddProduct || (product && onEditProduct)) && (
        <div className="flex items-center justify-end gap-2">
          {onAddProduct && (
            <Button
              type="button"
              size="sm"
              variant={product ? "secondary" : "primary"}
              onClick={() => onAddProduct(activeCode)}
              className="gap-1.5"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>Add product</span>
            </Button>
          )}
          {product && onEditProduct && (
            <Button
              type="button"
              size="sm"
              onClick={() => onEditProduct(product.stock_code)}
              className="gap-1.5"
            >
              <PencilIcon className="h-3.5 w-3.5" />
              <span>Edit product</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
