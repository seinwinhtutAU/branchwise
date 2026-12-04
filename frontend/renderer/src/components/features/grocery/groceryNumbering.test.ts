import { describe, it, expect } from "vitest";
import {
  formatGroceryDateCode,
  formatGrocerySaleNo,
  formatGroceryPurchaseNo,
  getNextDailyOrderNo,
  getNextStockCode,
} from "./groceryNumbering";

describe("Grocery POS Numbering Formatter", () => {
  it("formats date code correctly from date string (YYMMDD)", () => {
    expect(formatGroceryDateCode("2026-11-16")).toBe("261116");
    expect(formatGroceryDateCode("2025-01-05")).toBe("250105");
    expect(formatGroceryDateCode("2026-11-16T14:30:00+07:00")).toBe("261116");
  });

  it("formats sale numbers as S{YYMMDD}-{NNNN}", () => {
    expect(formatGrocerySaleNo(7, "2026-11-16")).toBe("S261116-0007");
    expect(formatGrocerySaleNo(1, "2026-11-16")).toBe("S261116-0001");
    expect(formatGrocerySaleNo(1234, "2025-05-20")).toBe("S250520-1234");
    expect(formatGrocerySaleNo(10005, "2026-11-16")).toBe("S261116-10005");
  });

  it("formats purchase numbers as P{YYMMDD}-{NNNN}", () => {
    expect(formatGroceryPurchaseNo(7, "2026-11-16")).toBe("P261116-0007");
    expect(formatGroceryPurchaseNo(42, "2026-03-09")).toBe("P260309-0042");
  });

  it("resets sequential numbers on a new date (0001, 0002...)", () => {
    const existingSales = [
      "S261119-0001",
      "S261119-0002",
      "S261119-0045",
      "S261120-0001",
      "S261120-0002",
    ];
    // Next sale on 2026-11-20 should be 0003
    expect(getNextDailyOrderNo("S", "2026-11-20", existingSales)).toBe("S261120-0003");

    // Next sale on new date 2026-11-21 should reset to 0001
    expect(getNextDailyOrderNo("S", "2026-11-21", existingSales)).toBe("S261121-0001");

    // Purchase numbers also reset to 0001 on new date
    const existingPurchases = ["P261119-0001"];
    expect(getNextDailyOrderNo("P", "2026-11-20", existingPurchases)).toBe("P261120-0001");
  });

  it("ignores non-numeric suffixes when deriving next daily order number", () => {
    const existing = ["S261120-VOID", "S261120-12a", "S261120-DRAFT", "S261120-0004"];
    expect(getNextDailyOrderNo("S", "2026-11-20", existing)).toBe("S261120-0005");
  });

  it("generates next sequential stock code BW-1, BW-2...", () => {
    const prods = [
      { sku_code: "BW-1" },
      { sku_code: "BW-2" },
      { sku_code: "OTHER" },
      { sku_code: "BW-9" },
    ];
    expect(getNextStockCode(prods)).toBe("BW-10");

    expect(getNextStockCode([])).toBe("BW-1");
  });
});
