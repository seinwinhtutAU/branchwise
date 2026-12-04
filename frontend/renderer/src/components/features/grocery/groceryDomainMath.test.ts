import { describe, it, expect } from "vitest";
import {
  allocatePaidAcrossItems,
  allocateNetItemPaidAmounts,
  buildMoneyCheckSummary,
  computeBoxAndPieceCost,
  computeCartTotals,
  computeDailyClosingDifferences,
  computeDailyClosingExpected,
  computeDashboardProfitSummary,
  computePurchaseLineGoods,
  computeSaleLineProfit,
  extractRecordDate,
  formatCompoundUnits,
  formatMMK,
  formatMoneyDiffStatus,
  getExpiryStatus,
  getMoneyDiffTone,
  isLowStockItem,
  resolveUnitMode,
} from "./groceryDomainMath";

describe("groceryDomainMath", () => {
  it("computes daily closing expected cash and online totals including starting cash and expenses", () => {
    const res = computeDailyClosingExpected({
      startingCash: 50000,
      systemCashSales: 200000,
      systemOnlineSales: 120000,
      cashExpenses: 30000,
      onlineExpenses: 20000,
    });
    expect(res.expectedCash).toBe(220000);
    expect(res.expectedOnline).toBe(100000);
  });

  it("computes daily closing cash, online, and net differences", () => {
    const diffs = computeDailyClosingDifferences({
      actualCash: 225000,
      actualOnline: 95000,
      expectedCash: 220000,
      expectedOnline: 100000,
    });
    expect(diffs.cashDiff).toBe(5000);
    expect(diffs.onlineDiff).toBe(-5000);
    expect(diffs.netDiff).toBe(0);
  });

  it("clamps percent discounts to 100% and amount discounts to gross total", () => {
    expect(
      computeCartTotals({ grossTotal: 10000, discountMode: "percent", discountValue: 150 }),
    ).toEqual({ grossTotal: 10000, discountAmount: 10000, totalPayable: 0 });

    expect(
      computeCartTotals({ grossTotal: 10000, discountMode: "amount", discountValue: 15000 }),
    ).toEqual({ grossTotal: 10000, discountAmount: 10000, totalPayable: 0 });
  });

  it("computes sale line profit using boxes * unitsPerBox + pieces when serverProfit is absent", () => {
    const profit = computeSaleLineProfit({
      totalAmount: 50000,
      discountAmount: 5000,
      boxesSold: 2,
      piecesSold: 3,
      unitsPerBox: 10,
      costPerPieceSnapshot: 1500,
    });
    // Net revenue = 45,000; total pieces = 23; cost = 34,500 => profit = 10,500
    expect(profit).toBe(10500);
  });

  it("formats MMK and compound Box/Pc units consistently", () => {
    expect(formatMMK(12500)).toBe("12,500 MMK");
    expect(formatCompoundUnits(0, 12)).toBe("0 Pcs");
    expect(formatCompoundUnits(14, 12)).toBe("1 Box + 2 Pcs");
    expect(formatCompoundUnits(-13, 12)).toBe("-1 Box + 1 Pc");
  });

  it("handles netRevenue and zero cost in computeSaleLineProfit without double-discounting", () => {
    expect(
      computeSaleLineProfit({
        totalAmount: 11000,
        netRevenue: 10000,
        discountAmount: 1000,
        boxesSold: 1,
        piecesSold: 0,
        unitsPerBox: 10,
        costPerPieceSnapshot: 700,
      }),
    ).toBe(3000);

    expect(
      computeSaleLineProfit({
        netRevenue: 5000,
        boxesSold: 0,
        piecesSold: 5,
        unitsPerBox: 10,
        costPerPieceSnapshot: 0,
      }),
    ).toBe(5000);

    // Server profit cannot exceed netRevenue even if historical snapshot was corrupted
    expect(
      computeSaleLineProfit({
        serverProfit: 7000,
        netRevenue: 5000,
      }),
    ).toBe(5000);
  });

  it("computes dashboard net profit as grossProfit minus expenses", () => {
    expect(computeDashboardProfitSummary({ grossProfit: 12000, expenses: 3500 })).toEqual({
      grossProfit: 12000,
      expenses: 3500,
      netProfit: 8500,
    });
    expect(computeDashboardProfitSummary({ grossProfit: 2000, expenses: 5000 }).netProfit).toBe(-3000);
  });

  it("allocates paid amounts across line items without rounding drift", () => {
    const shares = allocatePaidAcrossItems(100, [100, 100, 100]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(100);
    expect(shares).toEqual([33, 33, 34]);
    expect(allocatePaidAcrossItems(0, [5000, 2500])).toEqual([0, 0]);
  });

  it("extracts primary date without falling back to created_at when primaryDate exists", () => {
    expect(extractRecordDate("2026-11-18", "2026-11-22T12:00:00Z")).toBe("2026-11-18");
    expect(extractRecordDate(null, "2026-11-22T12:00:00Z")).toBe("2026-11-22");
  });

  it("builds identical Money Check summaries for Dashboard and Money Detail Panel", () => {
    const summary = buildMoneyCheckSummary({
      hasSavedClosing: true,
      startingCash: 10000,
      systemCashSales: 50000,
      systemOnlineSales: 30000,
      systemOnlineByMethod: { KPay: 20000, WavePay: 10000 },
      cashExpenses: 5000,
      onlineExpenses: 2000,
      onlineExpensesByMethod: { KPay: 2000 },
      actualCash: 55000,
      actualOnline: 28500,
      actualOnlineByMethod: { KPay: 18500, WavePay: 10000 },
      availableMethods: ["Cash", "KPay", "WavePay"],
    });

    expect(summary.isOverallPending).toBe(false);
    expect(summary.expectedCash).toBe(55000);
    expect(summary.cashDiff).toBe(0);
    expect(getMoneyDiffTone(summary.cashDiff, summary.isCashPending)).toBe("balanced");

    const kpay = summary.methodRows.find((m) => m.method === "KPay");
    expect(kpay?.expected).toBe(18000);
    expect(kpay?.diff).toBe(500);
    expect(getMoneyDiffTone(kpay?.diff, Boolean(kpay?.isPending))).toBe("over");

    expect(summary.expectedOnline).toBe(28000);
    expect(summary.actualOnline).toBe(28500);
    expect(summary.onlineDiff).toBe(500);
    expect(summary.netDiff).toBe(500);

    expect(formatMoneyDiffStatus(summary.netDiff, summary.isOverallPending, false)).toBe("+500 MMK Over");
    expect(formatMoneyDiffStatus(-1500, false, false)).toBe("−1,500 MMK Short");
    expect(getMoneyDiffTone(0, true)).toBe("pending");
    expect(formatMoneyDiffStatus(0, true, false)).toBe("Pending");

    // When hasSavedClosing is false, isOverallPending is true (for header badge),
    // while numeric diffs still compute normally (actual 0 - expected).
    const unsaved = buildMoneyCheckSummary({
      hasSavedClosing: false,
      startingCash: 0,
      systemCashSales: 20000,
      systemOnlineSales: 10000,
      systemOnlineByMethod: { KPay: 10000 },
      cashExpenses: 0,
      onlineExpenses: 0,
      actualCash: 0,
      actualOnline: 0,
    });
    expect(unsaved.isOverallPending).toBe(true);
    expect(unsaved.cashDiff).toBe(-20000);
    expect(unsaved.onlineDiff).toBe(-10000);
    expect(unsaved.netDiff).toBe(-30000);
    expect(unsaved.methodRows[0]?.diff).toBe(-10000);
  });

  it("allocates net item paid amounts with discount subtraction and overpayment cap", () => {
    // Gross items: [10000, 10000] = 20000, discount 2000 => net [9000, 9000] = 18000
    // Paid 25000 (cash tendered with change) caps at net 18000 => [9000, 9000]
    expect(allocateNetItemPaidAmounts(25000, [10000, 10000], 2000)).toEqual([9000, 9000]);

    // Partial payment after discount: net [6000, 12000], paid 9000 => [3000, 6000]
    expect(allocateNetItemPaidAmounts(9000, [7000, 14000], 3000)).toEqual([3000, 6000]);
  });

  it("evaluates low stock threshold consistently across views", () => {
    expect(isLowStockItem(20, 10, 2)).toBe(true);
    expect(isLowStockItem(21, 10, 2)).toBe(false);
    expect(isLowStockItem(0, 10, 2)).toBe(true);
  });

  it("evaluates expiry status with UTC date-boundary safety", () => {
    expect(getExpiryStatus(null, 30, "2026-11-22")).toEqual({ status: "none", daysLeft: null });
    expect(getExpiryStatus("2026-11-21", 30, "2026-11-22")).toEqual({ status: "expired", daysLeft: -1 });
    expect(getExpiryStatus("2026-11-22", 30, "2026-11-22")).toEqual({ status: "soon", daysLeft: 0 });
    expect(getExpiryStatus("2026-12-22", 30, "2026-11-22")).toEqual({ status: "soon", daysLeft: 30 });
    expect(getExpiryStatus("2026-12-23", 30, "2026-11-22")).toEqual({ status: "ok", daysLeft: 31 });
  });

  it("computes bidirectional box/piece cost and purchase goods total with 2-decimal precision", () => {
    expect(computeBoxAndPieceCost({ changedField: "box", valueStr: "10000", unitsPerBox: 12 })).toEqual({
      boxCostStr: "10000",
      pieceCostStr: "833.33",
    });
    expect(computeBoxAndPieceCost({ changedField: "piece", valueStr: "833.33", unitsPerBox: 12 })).toEqual({
      boxCostStr: "9999.96",
      pieceCostStr: "833.33",
    });
    expect(
      computePurchaseLineGoods({
        boxes: 2,
        pieces: 3,
        unitsPerBox: 10,
        pricePerBox: 10000,
        pricePerPiece: 1000,
      }),
    ).toBe(23000);
  });

  it("resolves unit modes and formats BOX, PIECE, and BOTH consistently", () => {
    expect(resolveUnitMode(undefined, 1)).toBe("PIECE");
    expect(resolveUnitMode(undefined, 12)).toBe("BOTH");
    expect(resolveUnitMode("BOX", 1)).toBe("BOX");
    expect(resolveUnitMode("PIECE", 1)).toBe("PIECE");

    expect(formatCompoundUnits(4, 1, "BOX")).toBe("4 Boxes");
    expect(formatCompoundUnits(2, 1, "BOX", true)).toBe("+2 Boxes");
    expect(formatCompoundUnits(4, 1, "PIECE")).toBe("4 Pcs");
    expect(formatCompoundUnits(2, 1, "PIECE", true)).toBe("+2 Pcs");
    expect(formatCompoundUnits(14, 12, "BOTH")).toBe("1 Box + 2 Pcs");
  });
});
