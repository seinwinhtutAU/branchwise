import React, { useMemo } from "react";
import { cn } from "@renderer/lib/utils";
import { ProductThumbnail } from "./ProductThumbnail";
import { ProductCodeLabel } from "./ProductCodeLabel";
import { ProductGroupSummary } from "./ProductGroupPicker";
import { useProduct } from "../masterData/masterData";
import { GROUP_LABELS, type ProductGroup } from "./products";

export interface ProductCellProps {
  stockCode?: string;
  displayCode?: string;
  groups?: string[];
  description?: string | null;
  supplierName?: string | null;
  imageUrl?: string | null;
  imageUrls?: string[];
  size?: "xs" | "sm" | "md";
  clickableThumbnail?: boolean;
  showAliases?: boolean;
  emptyPlaceholder?: string;
  className?: string;
}

/**
 * Aesthetic, highly readable table cell layout for products (Option A - Natural Business Flow).
 * - Line 1: Stock Code (bold, prominent) + Aliases tag + Refined Group badges (no dangling dots)
 * - Line 2: Product Description / Name (comfortable line height, natural wrap)
 * - Line 3: Supplier / Origin metadata (subtle muted text with comfortable spacing)
 */
export function ProductCell({
  stockCode,
  displayCode,
  groups: propGroups,
  description: propDescription,
  supplierName: propSupplierName,
  imageUrl,
  imageUrls,
  size = "sm",
  clickableThumbnail = true,
  showAliases = false,
  emptyPlaceholder = "Choose product",
  className,
}: ProductCellProps): React.JSX.Element {
  const product = useProduct(stockCode || "");

  const resolvedGroups = useMemo(() => {
    if (propGroups !== undefined) return propGroups;
    if (product?.product_groups && product.product_groups.length > 0) {
      return product.product_groups.map(
        (g) => GROUP_LABELS[g as ProductGroup] ?? g,
      );
    }
    if (product?.product_group && product.product_group !== "other") {
      const g = product.product_group;
      return [GROUP_LABELS[g as ProductGroup] ?? g];
    }
    return [];
  }, [propGroups, product]);

  const resolvedDescription = propDescription ?? product?.description ?? "";
  const resolvedSupplier = propSupplierName ?? "";

  if (!stockCode || !stockCode.trim()) {
    return (
      <div className={cn("flex items-center gap-2 text-text-muted", className)}>
        <ProductThumbnail size={size} clickable={false} />
        <span className="text-sm">{emptyPlaceholder}</span>
      </div>
    );
  }

  return (
    <div className={cn("flex items-start gap-2.5 min-w-0 py-0.5", className)}>
      <ProductThumbnail
        stockCode={stockCode}
        imageUrl={imageUrl}
        imageUrls={imageUrls}
        size={size}
        clickable={clickableThumbnail}
        className="mt-0.5 shrink-0"
      />
      <div className="min-w-0 flex-1 leading-snug">
        {/* Line 1: Stock Code + Aliases Badge + Refined Category Badges (Flow layout, no orphaned dots) */}
        <div className="flex items-center flex-wrap gap-1.5">
          <ProductCodeLabel
            stockCode={stockCode}
            displayCode={displayCode}
            showAliases={showAliases}
          />
          {resolvedGroups.length > 0 && (
            <ProductGroupSummary groups={resolvedGroups} />
          )}
        </div>

        {/* Line 2: Product Name / Description (clear, readable, unclipped) */}
        {resolvedDescription ? (
          <div className="mt-1 text-[13px] font-normal text-text-primary break-words leading-relaxed">
            {resolvedDescription}
          </div>
        ) : null}

        {/* Line 3: Supplier Metadata (subtle, clean, dedicated row) */}
        {resolvedSupplier ? (
          <div className="mt-0.5 text-xs text-text-muted leading-tight">
            Supplier: {resolvedSupplier}
          </div>
        ) : null}
      </div>
    </div>
  );
}
