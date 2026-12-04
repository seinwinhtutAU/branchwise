/**
 * Unified Numbering Utilities for BranchWise Grocery POS
 *
 * Rules:
 * - Sale Order No: S{YYMMDD}-{NNNN} (e.g. S261120-0001, resets to 0001 per date)
 * - Purchase Order No: P{YYMMDD}-{NNNN} (e.g. P261120-0001, resets to 0001 per date)
 * - Stock Code: STK1, STK2, STK3... (sequential auto-increment)
 */

export function formatGroceryDateCode(dateInput?: string | Date | null): string {
  if (!dateInput) {
    const now = new Date();
    const yy = String(now.getFullYear()).slice(-2);
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    return `${yy}${mm}${dd}`;
  }
  if (typeof dateInput === "string") {
    const raw = dateInput.trim();
    const clean = raw.slice(0, 10);
    const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
      return `${match[1].slice(-2)}${match[2]}${match[3]}`;
    }
  }
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) {
    const now = new Date();
    const yy = String(now.getFullYear()).slice(-2);
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    return `${yy}${mm}${dd}`;
  }
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yy}${mm}${dd}`;
}

export function formatGrocerySaleNo(seq: number | string, dateInput?: string | Date | null): string {
  const dateCode = formatGroceryDateCode(dateInput);
  const num = String(seq || 0).padStart(4, "0");
  return `S${dateCode}-${num}`;
}

export function formatGroceryPurchaseNo(seq: number | string, dateInput?: string | Date | null): string {
  const dateCode = formatGroceryDateCode(dateInput);
  const num = String(seq || 0).padStart(4, "0");
  return `P${dateCode}-${num}`;
}

/**
 * Calculates the next sequential order number for a given date.
 * If there are no existing orders for that date, starts at 0001.
 * If orders exist for that date, increments the highest sequence number found on that date.
 */
export function getNextDailyOrderNo(
  type: "S" | "P",
  dateInput: string | Date | null | undefined,
  existingOrderNos: (string | undefined | null)[],
): string {
  const dateCode = formatGroceryDateCode(dateInput);
  const prefix = `${type}${dateCode}-`;
  let maxSeq = 0;

  for (const raw of existingOrderNos) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (trimmed.startsWith(prefix)) {
      const suffix = trimmed.slice(prefix.length);
      if (/^\d+$/.test(suffix)) {
        const num = parseInt(suffix, 10);
        if (num > maxSeq) {
          maxSeq = num;
        }
      }
    }
  }

  const nextSeq = maxSeq + 1;
  return `${prefix}${String(nextSeq).padStart(4, "0")}`;
}

/**
 * Generates the next sequential stock code in the format BW-1, BW-2...
 */
export function getNextStockCode(existingProducts: { sku_code?: string | null }[]): string {
  let maxNum = 0;
  const pattern = /^BW-(\d+)$/i;

  for (const p of existingProducts || []) {
    if (!p.sku_code) continue;
    const match = p.sku_code.trim().match(pattern);
    if (match) {
      const num = parseInt(match[1], 10);
      if (!isNaN(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }

  return `BW-${maxNum + 1}`;
}
