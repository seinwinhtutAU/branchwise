/**
 * Sorting logic for supplier voucher order items by Product (stock_code).
 * Rule:
 * 1. Codes starting with letters (A-Z / a-z) come first.
 * 2. Codes starting with digits (0-9) come AFTER A-Z.
 * 3. Within each group, natural sorting is used (e.g. "A2" before "A10", "20" before "101").
 * 4. Blank / empty codes always stay at the end.
 */

export type ProductSortOrder = "none" | "asc" | "desc";

export function compareProductCodes(
  aCode?: string | null,
  bCode?: string | null,
): number {
  const a = (aCode ?? "").trim();
  const b = (bCode ?? "").trim();

  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;

  const aIsDigit = /^[0-9]/.test(a);
  const bIsDigit = /^[0-9]/.test(b);

  // If one starts with a letter/non-digit and the other starts with a digit:
  // Non-digit (A-Z) comes before digit (0-9)
  if (!aIsDigit && bIsDigit) {
    return -1;
  }
  if (aIsDigit && !bIsDigit) {
    return 1;
  }

  // If both start with letters or both start with digits, natural compare:
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function sortVoucherLines<T extends { stock_code?: string | null }>(
  lines: T[],
  order: ProductSortOrder,
): T[] {
  if (order === "none") return lines;
  const multiplier = order === "asc" ? 1 : -1;

  return [...lines].sort((a, b) => {
    const aEmpty = !(a.stock_code ?? "").trim();
    const bEmpty = !(b.stock_code ?? "").trim();

    // Blank rows always stay at the end regardless of direction
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;

    return multiplier * compareProductCodes(a.stock_code, b.stock_code);
  });
}
