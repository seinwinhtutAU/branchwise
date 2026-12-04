export interface DailyClosingExpectedInput {
  startingCash: number;
  systemCashSales: number;
  systemOnlineSales: number;
  cashExpenses: number;
  onlineExpenses: number;
}

export interface DailyClosingExpectedResult {
  expectedCash: number;
  expectedOnline: number;
}

export function computeDailyClosingExpected(
  input: DailyClosingExpectedInput,
): DailyClosingExpectedResult {
  const expectedCash =
    (Number(input.startingCash) || 0) +
    (Number(input.systemCashSales) || 0) -
    (Number(input.cashExpenses) || 0);
  const expectedOnline =
    (Number(input.systemOnlineSales) || 0) - (Number(input.onlineExpenses) || 0);
  return { expectedCash, expectedOnline };
}

export interface DailyClosingDiffInput {
  actualCash: number;
  actualOnline: number;
  expectedCash: number;
  expectedOnline: number;
}

export interface DailyClosingDiffResult {
  cashDiff: number;
  onlineDiff: number;
  netDiff: number;
}

export function computeDailyClosingDifferences(
  input: DailyClosingDiffInput,
): DailyClosingDiffResult {
  const cashDiff = (Number(input.actualCash) || 0) - (Number(input.expectedCash) || 0);
  const onlineDiff = (Number(input.actualOnline) || 0) - (Number(input.expectedOnline) || 0);
  return {
    cashDiff,
    onlineDiff,
    netDiff: cashDiff + onlineDiff,
  };
}

export interface CartTotalsInput {
  grossTotal: number;
  discountMode: "percent" | "amount";
  discountValue: number;
}

export interface CartTotalsResult {
  grossTotal: number;
  discountAmount: number;
  totalPayable: number;
}

export function computeCartTotals(input: CartTotalsInput): CartTotalsResult {
  const gross = Math.max(0, Number(input.grossTotal) || 0);
  const rawVal = Math.max(0, Number(input.discountValue) || 0);
  const discountAmount =
    input.discountMode === "percent"
      ? Math.round((gross * Math.min(100, rawVal)) / 100)
      : Math.min(gross, rawVal);
  return {
    grossTotal: gross,
    discountAmount,
    totalPayable: Math.max(0, gross - discountAmount),
  };
}

export interface SaleLineProfitInput {
  serverProfit?: number | null;
  netRevenue?: number | null;
  totalAmount?: number | null;
  discountAmount?: number | null;
  paidAmount?: number | null;
  boxesSold?: number | null;
  piecesSold?: number | null;
  unitsPerBox?: number | null;
  costPerPieceSnapshot?: number | null;
}

export function computeSaleLineProfit(input: SaleLineProfitInput): number {
  const hasNetRevenue = input.netRevenue !== null && input.netRevenue !== undefined;
  let netRevenue: number;
  if (hasNetRevenue) {
    netRevenue = Math.max(0, Number(input.netRevenue) || 0);
  } else {
    const gross = Number(input.totalAmount ?? input.paidAmount ?? 0) || 0;
    const disc = Math.max(0, Number(input.discountAmount ?? 0) || 0);
    netRevenue = Math.max(0, gross - disc);
  }
  if (input.serverProfit !== null && input.serverProfit !== undefined) {
    const sp = Number(input.serverProfit) || 0;
    const hasRevenueBound =
      hasNetRevenue ||
      (input.totalAmount !== null && input.totalAmount !== undefined);
    return hasRevenueBound ? Math.min(sp, Math.round(netRevenue)) : sp;
  }
  const costPerPiece = Math.max(0, Number(input.costPerPieceSnapshot ?? 0) || 0);
  if (costPerPiece <= 0) {
    return hasNetRevenue ? Math.round(netRevenue) : 0;
  }
  const unitsPerBox = Math.max(1, Number(input.unitsPerBox ?? 1) || 1);
  const totalPieces =
    Math.max(0, Number(input.boxesSold ?? 0) || 0) * unitsPerBox +
    Math.max(0, Number(input.piecesSold ?? 0) || 0);
  return Math.round(netRevenue - totalPieces * costPerPiece);
}

export interface DashboardProfitInput {
  grossProfit: number;
  expenses: number;
}

export interface DashboardProfitSummary {
  grossProfit: number;
  expenses: number;
  netProfit: number;
}

export function computeDashboardProfitSummary(
  input: DashboardProfitInput,
): DashboardProfitSummary {
  const grossProfit = Number(input.grossProfit) || 0;
  const expenses = Math.max(0, Number(input.expenses) || 0);
  return {
    grossProfit,
    expenses,
    netProfit: grossProfit - expenses,
  };
}

export function allocatePaidAcrossItems(totalPaid: number, itemTotals: number[]): number[] {
  const n = itemTotals.length;
  if (n === 0) return [];
  const target = Math.max(0, Math.round(Number(totalPaid) || 0));
  const gross = itemTotals.reduce((s, v) => s + Math.max(0, Number(v) || 0), 0);
  if (target === 0) return itemTotals.map(() => 0);
  if (gross <= 0) {
    const base = Math.floor(target / n);
    return itemTotals.map((_, idx) => (idx === n - 1 ? target - base * (n - 1) : base));
  }
  let cum = 0;
  return itemTotals.map((val, idx) => {
    if (idx === n - 1) {
      return Math.max(0, target - cum);
    }
    const share = Math.round((Math.max(0, Number(val) || 0) / gross) * target);
    const bounded = Math.min(share, target - cum);
    cum += bounded;
    return bounded;
  });
}

export function extractRecordDate(
  primaryDate?: string | null,
  createdAt?: string | null,
): string {
  if (primaryDate && typeof primaryDate === "string" && primaryDate.trim()) {
    return primaryDate.trim().slice(0, 10);
  }
  if (createdAt && typeof createdAt === "string" && createdAt.trim()) {
    return createdAt.trim().slice(0, 10);
  }
  return "";
}

export type MoneyDiffTone = "pending" | "balanced" | "over" | "short";

export function getMoneyDiffTone(
  diff: number | null | undefined,
  isPending: boolean,
): MoneyDiffTone {
  if (isPending || diff === null || diff === undefined) return "pending";
  if (Math.abs(diff) < 0.01 || Math.round(Math.abs(diff)) === 0) return "balanced";
  return diff > 0 ? "over" : "short";
}

export function formatMoneyDiffStatus(
  diff: number | null | undefined,
  isPending: boolean,
  isMy = false,
): string {
  const tone = getMoneyDiffTone(diff, isPending);
  if (tone === "pending") {
    return isMy ? "မရေတွက်ရသေးပါ" : "Pending";
  }
  if (tone === "balanced") {
    return isMy ? "ကိုက်ညီပါသည် ✓" : "Balanced ✓";
  }
  const absFormatted = formatMMK(Math.abs(Number(diff) || 0));
  if (tone === "over") {
    return `+${absFormatted} ${isMy ? "ပို" : "Over"}`;
  }
  return `−${absFormatted} ${isMy ? "လို" : "Short"}`;
}

export function getToneTextClass(tone: MoneyDiffTone): string {
  switch (tone) {
    case "balanced":
      return "text-emerald-600 dark:text-emerald-400";
    case "over":
      return "text-blue-600 dark:text-blue-400";
    case "short":
      return "text-rose-600 dark:text-rose-400";
    default:
      return "text-text-muted";
  }
}

export function getToneBadgeClass(tone: MoneyDiffTone): string {
  switch (tone) {
    case "balanced":
      return "text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-400 dark:bg-emerald-950/40 dark:border-emerald-900/40";
    case "over":
      return "text-blue-700 bg-blue-50 border-blue-200 dark:text-blue-400 dark:bg-blue-950/40 dark:border-blue-900/40";
    case "short":
      return "text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-400 dark:bg-rose-950/40 dark:border-rose-900/40";
    default:
      return "text-text-muted bg-bg-subtle border-border";
  }
}

export function getNonCashMethodsList(sources: {
  availableMethods?: string[];
  systemOnlineByMethod?: Record<string, number> | null;
  onlineExpensesByMethod?: Record<string, number> | null;
  actualOnlineByMethod?: Record<string, number | string> | null;
}): string[] {
  const seenLower = new Set<string>();
  const result: string[] = [];
  const add = (raw: string): void => {
    const clean = (raw || "").trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    if (lower === "cash" || seenLower.has(lower)) return;
    seenLower.add(lower);
    result.push(clean);
  };
  (sources.availableMethods || []).forEach(add);
  Object.keys(sources.systemOnlineByMethod || {}).forEach(add);
  Object.keys(sources.onlineExpensesByMethod || {}).forEach(add);
  Object.keys(sources.actualOnlineByMethod || {}).forEach(add);
  return result;
}

export interface MoneyCheckMethodRow {
  method: string;
  posSales: number;
  expenses: number;
  expected: number;
  counted: number;
  diff: number | null;
  isPending: boolean;
}

export interface MoneyCheckSummaryInput {
  startingCash: number;
  systemCashSales: number;
  systemOnlineSales: number;
  systemOnlineByMethod?: Record<string, number> | null;
  cashExpenses: number;
  onlineExpenses: number;
  onlineExpensesByMethod?: Record<string, number> | null;
  actualCash: number;
  actualOnline: number;
  actualOnlineByMethod?: Record<string, number | string> | null;
  hasSavedClosing: boolean;
  availableMethods?: string[];
}

export interface MoneyCheckSummary {
  startingCash: number;
  systemCashSales: number;
  cashExpenses: number;
  expectedCash: number;
  actualCash: number;
  cashDiff: number | null;
  isCashPending: boolean;

  systemOnlineSales: number;
  onlineExpenses: number;
  expectedOnline: number;
  actualOnline: number;
  onlineDiff: number | null;
  isDigitalPending: boolean;

  totalExpected: number;
  totalCounted: number;
  netDiff: number | null;
  isOverallPending: boolean;
  hasSavedClosing: boolean;

  methodRows: MoneyCheckMethodRow[];
}

export function buildMoneyCheckSummary(
  input: MoneyCheckSummaryInput,
): MoneyCheckSummary {
  const startingCash = Math.max(0, Number(input.startingCash) || 0);
  const systemCashSales = Number(input.systemCashSales) || 0;
  const systemOnlineSales = Number(input.systemOnlineSales) || 0;
  const cashExpenses = Number(input.cashExpenses) || 0;
  const onlineExpenses = Number(input.onlineExpenses) || 0;
  const actualCash = Math.max(0, Number(input.actualCash) || 0);
  const actualOnline = Math.max(0, Number(input.actualOnline) || 0);
  const hasSavedClosing = Boolean(input.hasSavedClosing);

  const { expectedCash, expectedOnline } = computeDailyClosingExpected({
    startingCash,
    systemCashSales,
    systemOnlineSales,
    cashExpenses,
    onlineExpenses,
  });

  // Pending strictly indicates that the daily money check has not been saved/completed yet.
  // Numeric fields and difference rows always display real numbers (0 MMK when uncounted).
  const isCashPending = !hasSavedClosing;
  const isDigitalPending = !hasSavedClosing;
  const isOverallPending = !hasSavedClosing;

  const { cashDiff: rawCashDiff, onlineDiff: rawOnlineDiff, netDiff: rawNetDiff } =
    computeDailyClosingDifferences({
      actualCash,
      actualOnline,
      expectedCash,
      expectedOnline,
    });

  const methods = getNonCashMethodsList({
    availableMethods: input.availableMethods,
    systemOnlineByMethod: input.systemOnlineByMethod,
    onlineExpensesByMethod: input.onlineExpensesByMethod,
    actualOnlineByMethod: input.actualOnlineByMethod,
  });

  const findCaseInsensitive = (
    map: Record<string, number | string> | null | undefined,
    method: string,
  ): number => {
    if (!map) return 0;
    if (method in map) {
      const raw = map[method];
      return typeof raw === "string" ? parseFloat(raw.replace(/,/g, "")) || 0 : Number(raw) || 0;
    }
    const target = method.toLowerCase();
    for (const [k, v] of Object.entries(map)) {
      if (k.trim().toLowerCase() === target) {
        return typeof v === "string" ? parseFloat(v.replace(/,/g, "")) || 0 : Number(v) || 0;
      }
    }
    return 0;
  };

  const methodRows: MoneyCheckMethodRow[] = methods.map((method) => {
    const posSales = findCaseInsensitive(input.systemOnlineByMethod, method);
    const expenses = findCaseInsensitive(input.onlineExpensesByMethod, method);
    const expected = posSales - expenses;
    const counted = findCaseInsensitive(input.actualOnlineByMethod, method);
    return {
      method,
      posSales,
      expenses,
      expected,
      counted,
      diff: counted - expected,
      isPending: isDigitalPending,
    };
  });

  return {
    startingCash,
    systemCashSales,
    cashExpenses,
    expectedCash,
    actualCash,
    cashDiff: rawCashDiff,
    isCashPending,

    systemOnlineSales,
    onlineExpenses,
    expectedOnline,
    actualOnline,
    onlineDiff: rawOnlineDiff,
    isDigitalPending,

    totalExpected: expectedCash + expectedOnline,
    totalCounted: actualCash + actualOnline,
    netDiff: rawNetDiff,
    isOverallPending,
    hasSavedClosing,

    methodRows,
  };
}

export function formatMMK(amount: number, withSuffix = true): string {
  const rounded = Math.round(Number(amount) || 0).toLocaleString();
  return withSuffix ? `${rounded} MMK` : rounded;
}

export type GroceryUnitMode = "BOTH" | "BOX" | "PIECE";

export function resolveUnitMode(
  unitMode?: string | null,
  unitsPerBox?: number | null,
): GroceryUnitMode {
  const m = (unitMode || "").trim().toUpperCase();
  const u = Math.max(1, Math.floor(Number(unitsPerBox) || 1));
  if (m === "BOX" || m === "PIECE") return m;
  if (m === "BOTH" && u > 1) return "BOTH";
  return u > 1 ? "BOTH" : "PIECE";
}

export function formatCompoundUnits(
  totalUnits: number,
  unitsPerBox: number,
  unitMode?: string | null,
  isDelta = false,
): string {
  const u = Math.max(1, Math.floor(Number(unitsPerBox) || 1));
  const mode = resolveUnitMode(unitMode, u);
  const total = Math.trunc(Number(totalUnits) || 0);
  if (total === 0) {
    if (mode === "BOX") return "0 Boxes";
    return "0 Pcs";
  }
  const sign = total < 0 ? "-" : isDelta ? "+" : "";
  const abs = Math.abs(total);
  if (mode === "BOX") {
    return `${sign}${abs} ${abs === 1 ? "Box" : "Boxes"}`;
  }
  if (mode === "PIECE") {
    return `${sign}${abs} ${abs === 1 ? "Pc" : "Pcs"}`;
  }
  const boxes = Math.floor(abs / u);
  const pcs = abs % u;
  const parts: string[] = [];
  if (boxes > 0) parts.push(`${boxes} ${boxes === 1 ? "Box" : "Boxes"}`);
  if (pcs > 0) parts.push(`${pcs} ${pcs === 1 ? "Pc" : "Pcs"}`);
  return `${sign}${parts.join(" + ")}`;
}

export function allocateNetItemPaidAmounts(
  totalPaid: number,
  grossItemTotals: number[],
  totalDiscount: number,
): number[] {
  const grossSum = grossItemTotals.reduce((s, v) => s + Math.max(0, Number(v) || 0), 0);
  const effDiscount =
    grossSum > 0 ? Math.min(Math.max(0, Number(totalDiscount) || 0), grossSum) : 0;
  const allocatedDiscounts = allocatePaidAcrossItems(effDiscount, grossItemTotals);
  const netItemTotals = grossItemTotals.map((g, idx) =>
    Math.max(0, Math.round((Math.max(0, Number(g) || 0) - (allocatedDiscounts[idx] ?? 0)) * 100) / 100),
  );
  const netSum = netItemTotals.reduce((s, v) => s + v, 0);
  const cappedPaid = Math.min(Math.max(0, Number(totalPaid) || 0), netSum);
  return allocatePaidAcrossItems(cappedPaid, netItemTotals);
}

export function isLowStockItem(
  totalUnits: number,
  unitsPerBox: number,
  thresholdBoxes = 2,
): boolean {
  const u = Math.max(1, Number(unitsPerBox) || 1);
  const units = Number(totalUnits) || 0;
  return units <= u * Math.max(0, thresholdBoxes);
}

export interface ExpiryStatusResult {
  status: "none" | "expired" | "soon" | "ok";
  daysLeft: number | null;
}

export function getExpiryStatus(
  expireDateStr?: string | null,
  soonDays = 30,
  referenceDateStr?: string,
): ExpiryStatusResult {
  if (!expireDateStr || typeof expireDateStr !== "string") {
    return { status: "none", daysLeft: null };
  }
  const cleanExp = expireDateStr.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanExp)) {
    return { status: "none", daysLeft: null };
  }
  const refStr = referenceDateStr
    ? referenceDateStr.trim().slice(0, 10)
    : (() => {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      })();
  const expMs = Date.parse(`${cleanExp}T00:00:00Z`);
  const refMs = Date.parse(`${refStr}T00:00:00Z`);
  if (!Number.isFinite(expMs) || !Number.isFinite(refMs)) {
    return { status: "none", daysLeft: null };
  }
  const daysLeft = Math.round((expMs - refMs) / 86_400_000);
  if (daysLeft < 0) return { status: "expired", daysLeft };
  if (daysLeft <= soonDays) return { status: "soon", daysLeft };
  return { status: "ok", daysLeft };
}

export function computeBoxAndPieceCost(params: {
  changedField: "box" | "piece";
  valueStr: string;
  unitsPerBox: number;
}): { boxCostStr: string; pieceCostStr: string } {
  const u = Math.max(1, Number(params.unitsPerBox) || 1);
  const cleaned = params.valueStr.replace(/,/g, "").trim();
  if (!cleaned) {
    return { boxCostStr: "", pieceCostStr: "" };
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) {
    return params.changedField === "box"
      ? { boxCostStr: params.valueStr, pieceCostStr: "" }
      : { boxCostStr: "", pieceCostStr: params.valueStr };
  }
  if (params.changedField === "box") {
    const pieceCost = Math.round((num / u) * 100) / 100;
    return { boxCostStr: params.valueStr, pieceCostStr: String(pieceCost) };
  }
  const boxCost = Math.round(num * u * 100) / 100;
  return { boxCostStr: String(boxCost), pieceCostStr: params.valueStr };
}

export function computePurchaseLineGoods(params: {
  boxes: number;
  pieces: number;
  unitsPerBox: number;
  pricePerBox: number;
  pricePerPiece?: number | null;
}): number {
  const boxes = Math.max(0, Number(params.boxes) || 0);
  const pieces = Math.max(0, Number(params.pieces) || 0);
  const u = Math.max(1, Number(params.unitsPerBox) || 1);
  const pBox = Math.max(0, Number(params.pricePerBox) || 0);
  const effPiece =
    params.pricePerPiece !== null &&
    params.pricePerPiece !== undefined &&
    Number(params.pricePerPiece) > 0
      ? Number(params.pricePerPiece)
      : pBox / u;
  return Math.round((boxes * pBox + pieces * effPiece) * 100) / 100;
}

export function initializeBillQtyMap(billList: readonly number[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const b of billList) {
    map[String(b)] = 0;
  }
  return map;
}

export type ReceivedValidationStatus =
  | "empty"
  | "valid"
  | "invalid"
  | "negative"
  | "less_than_total"
  | "exceeds_total";

export interface ReceivedValidationResult {
  status: ReceivedValidationStatus;
  amount: number;
}

/**
 * Validates a cashier-entered received amount against the order total.
 * Grocery Sell requires exact payment (no change and no partial/short payment).
 */
export function validateReceivedAmount(
  rawStr: string,
  totalBill: number,
): ReceivedValidationResult {
  const cleaned = rawStr.trim().replace(/,/g, "");
  if (!cleaned) {
    return { status: "empty", amount: Math.max(0, totalBill) };
  }
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) {
    return { status: "invalid", amount: 0 };
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { status: "invalid", amount: 0 };
  }
  if (num < 0) {
    return { status: "negative", amount: 0 };
  }
  const safeTotal = Math.max(0, totalBill);
  if (num < safeTotal) {
    return { status: "less_than_total", amount: num };
  }
  if (num > safeTotal) {
    return { status: "exceeds_total", amount: num };
  }
  return { status: "valid", amount: num };
}
