// What the business actually sells, beyond the code on the box. A stock code alone —
// "A1001" — tells nobody which shoe is meant, so every product carries a description and
// the product_group it belongs to: man, lady or child. The product_group is how the business thinks about
// its range, and it is the difference between "we are short of B2001" and "we are short of
// ladies' sandals".
//
// Orders, vouchers, receivings and stock all keep the description and product_group on the line
// itself rather than looking them up, so a line still reads properly when a product is
// renamed later. This list is what the wizards offer while someone is typing, so the same
// product is not written three different ways on three screens.
//
// Product master data is hydrated from the backend by masterData.ts.

import { type Unit, type UnitConversions } from "./units";

export type ProductGroup = "man" | "lady" | "child" | "other";

export const PRODUCT_GROUPS: ProductGroup[] = ["man", "lady", "child", "other"];

export const GROUP_LABELS: Record<ProductGroup, string> = {
  man: "Man",
  lady: "Lady",
  child: "Child",
  other: "Other",
};

/** Catalog still carries a legacy primary group; custom shared inventory groups map to Other. */
export function legacyProductGroup(group: string): ProductGroup {
  return PRODUCT_GROUPS.includes(group.toLocaleLowerCase() as ProductGroup)
    ? (group.toLocaleLowerCase() as ProductGroup)
    : "other";
}

/** Normalize codes at UI boundaries so a legacy alias can never render twice. */
export function uniqueStockCodes(
  codes: Iterable<string | null | undefined>,
): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of codes) {
    const code = raw?.trim().toUpperCase() ?? "";
    if (!code || seen.has(code)) continue;
    seen.add(code);
    unique.push(code);
  }
  return unique;
}

export interface Product {
  product_id?: string;
  stock_code: string;
  canonical_stock_code?: string;
  description: string;
  product_group: ProductGroup;
  default_unit: Unit;
  /** The rate to copy into a new transaction line. Existing lines keep their own copy. */
  default_unit_conversions?: UnitConversions;
  /** Suggested prices only, in Kyat — pre-fill a new order/voucher line and nothing
   *  more. A line always keeps its own price once created, since what a factory
   *  actually charges or a customer actually pays varies deal to deal. */
  default_selling_price?: number;
  default_buying_price?: number;
  /** Flexible catalog tags; product_group remains the primary legacy group on transaction lines. */
  product_groups?: string[];
  /** Alternate labels or barcodes directly on this catalog row. */
  stock_aliases?: string[];
  /** All codes resolving to this identity (own aliases plus linked members). */
  recognized_stock_codes?: string[];
  image_url?: string | null;
  image_urls?: string[];
  version_id?: number;
}
