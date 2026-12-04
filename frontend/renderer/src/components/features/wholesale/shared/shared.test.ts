import { describe, expect, it, vi } from "vitest";
import {
  colorNameProblem,
  duplicateStockCodeProblem,
  formatDate,
  formatKyat,
  groupByDateDescending,
  pairsToQuantityShorthand,
  parseQuantityShorthand,
  quantityShorthandPairs,
  quantityShorthandProblem,
  todayIso,
} from "./shared";
import { formatIn } from "./units";

describe("parseQuantityShorthand", () => {
  it("reads a bare number as one piece with no unit of its own", () => {
    expect(parseQuantityShorthand("13")).toEqual([{ qty: 13, unit: undefined }]);
  });

  it("reads a single lettered piece", () => {
    expect(parseQuantityShorthand("13p")).toEqual([{ qty: 13, unit: "pair" }]);
    expect(parseQuantityShorthand("2s")).toEqual([{ qty: 2, unit: "set" }]);
    expect(parseQuantityShorthand("1d")).toEqual([{ qty: 1, unit: "dozen" }]);
  });

  it("reads several pieces run together with no separator", () => {
    expect(parseQuantityShorthand("1s3p")).toEqual([
      { qty: 1, unit: "set" },
      { qty: 3, unit: "pair" },
    ]);
  });

  it("treats a comma, a plus, or a space as the same as no separator at all", () => {
    const expected = [
      { qty: 1, unit: "set" },
      { qty: 3, unit: "pair" },
    ];
    expect(parseQuantityShorthand("1s+3p")).toEqual(expected);
    expect(parseQuantityShorthand("1s,3p")).toEqual(expected);
    expect(parseQuantityShorthand("1s 3p")).toEqual(expected);
  });

  it("is empty for a blank box", () => {
    expect(parseQuantityShorthand("")).toEqual([]);
    expect(parseQuantityShorthand("   ")).toEqual([]);
  });
});

describe("quantityShorthandPairs", () => {
  it("reads a bare number in the field's own unit", () => {
    expect(quantityShorthandPairs("13", "pair")).toBe(13);
    expect(quantityShorthandPairs("2", "set")).toBe(12);
  });

  it("adds up mixed pieces regardless of the field's own unit", () => {
    // 1 set (6 pairs) + 3 pairs = 9 pairs, whatever unit the box itself defaults to.
    expect(quantityShorthandPairs("1s3p", "pair")).toBe(9);
    expect(quantityShorthandPairs("1s3p", "set")).toBe(9);
  });

  it("is 0 for an empty box", () => {
    expect(quantityShorthandPairs("", "pair")).toBe(0);
  });
});

describe("quantityShorthandProblem", () => {
  it("accepts a blank box, a bare number, and a lettered piece", () => {
    expect(quantityShorthandProblem("")).toBeNull();
    expect(quantityShorthandProblem("13")).toBeNull();
    expect(quantityShorthandProblem("13p")).toBeNull();
  });

  it("accepts several lettered pieces, with or without separators", () => {
    expect(quantityShorthandProblem("1s3p")).toBeNull();
    expect(quantityShorthandProblem("1s+3p")).toBeNull();
    expect(quantityShorthandProblem("1s, 3p")).toBeNull();
  });

  it("rejects a second piece with no unit of its own — ambiguous once there's more than one", () => {
    expect(quantityShorthandProblem("1s3")).not.toBeNull();
  });

  it("rejects a piece with an unrecognised letter", () => {
    expect(quantityShorthandProblem("13x")).not.toBeNull();
  });

  it("rejects a zero or negative count", () => {
    expect(quantityShorthandProblem("0p")).not.toBeNull();
  });

  it("rejects text with no digits at all", () => {
    expect(quantityShorthandProblem("abc")).not.toBeNull();
  });
});

describe("pairsToQuantityShorthand", () => {
  it("writes an exact number of sets as just the set piece", () => {
    expect(pairsToQuantityShorthand(12)).toBe("2s");
  });

  it("writes anything smaller than one set as just the pair piece", () => {
    expect(pairsToQuantityShorthand(3)).toBe("3p");
  });

  it("writes a mixed total as both pieces", () => {
    expect(pairsToQuantityShorthand(9)).toBe("1s3p");
  });

  it("is empty for nothing", () => {
    expect(pairsToQuantityShorthand(0)).toBe("");
  });

  it("round-trips back through quantityShorthandPairs", () => {
    for (const pairs of [3, 6, 7, 12, 15, 83]) {
      const shorthand = pairsToQuantityShorthand(pairs);
      expect(quantityShorthandPairs(shorthand, "pair")).toBe(pairs);
    }
  });
});

describe("formatKyat (Option A - smart decimals)", () => {
  it("formats integers cleanly without trailing .00", () => {
    expect(formatKyat(15000)).toBe("15,000 MMK");
    expect(formatKyat(0)).toBe("0 MMK");
    expect(formatKyat(100)).toBe("100 MMK");
  });

  it("formats numbers with decimals to 2 decimal places", () => {
    expect(formatKyat(1250.5)).toBe("1,250.50 MMK");
    expect(formatKyat(1250.25)).toBe("1,250.25 MMK");
    expect(formatKyat(0.75)).toBe("0.75 MMK");
  });
});

describe("duplicateStockCodeProblem", () => {
  it("detects exact duplicate stock codes", () => {
    const lines = [{ stock_code: "A1001" }, { stock_code: "a1001" }];
    expect(duplicateStockCodeProblem(lines, 0)).toBeNull();
    expect(duplicateStockCodeProblem(lines, 1)).toBe(
      "Already used on line 1 — add the quantity there instead.",
    );
  });

  it("detects duplicate stock codes via canonical resolution", () => {
    const lines = [{ stock_code: "A1001" }, { stock_code: "A1001-ALT" }];
    const resolveCanonical = (code: string): string =>
      code === "A1001-ALT" ? "A1001" : code;
    expect(duplicateStockCodeProblem(lines, 0, resolveCanonical)).toBeNull();
    expect(duplicateStockCodeProblem(lines, 1, resolveCanonical)).toBe(
      "Already used on line 1 — add the quantity there instead.",
    );
  });
});

describe("colorNameProblem", () => {
  it("accepts standard English, Myanmar script, parenthetical and middle digits", () => {
    expect(colorNameProblem("Black")).toBeNull();
    expect(colorNameProblem("Mix (No White)")).toBeNull();
    expect(colorNameProblem("Mix 2 Tone")).toBeNull();
    expect(colorNameProblem("အနက်ရောင်")).toBeNull();
  });

  it("rejects empty names, trailing digits, and invalid punctuation", () => {
    expect(colorNameProblem("   ")).not.toBeNull();
    expect(colorNameProblem("Black 2")).not.toBeNull();
    expect(colorNameProblem("Red@Home")).not.toBeNull();
  });
});

describe("groupByDateDescending", () => {
  it("groups items by normalized ISO calendar date newest-first and puts empty dates last", () => {
    const items = [
      { id: "a", date: "2026-11-20" },
      { id: "b", date: "2026-11-25T09:15:00" },
      { id: "c", date: "" },
      { id: "d", date: "2026-11-25" },
    ];
    const groups = groupByDateDescending(items, (x) => x.date);
    expect(groups.map((g) => g.dateKey)).toEqual([
      "2026-11-25",
      "2026-11-20",
      "Unknown date",
    ]);
    expect(groups[0].items.map((i) => i.id)).toEqual(["b", "d"]);
    expect(groups[1].items.map((i) => i.id)).toEqual(["a"]);
    expect(groups[2].label).toBe("Unknown date");
  });
});

describe("local date & negative unit formatting", () => {
  it("formats YYYY-MM-DD as local calendar date and todayIso uses local date", () => {
    expect(formatDate("2026-11-26")).toContain("Nov 2026");
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 26, 0, 15, 0));
    expect(todayIso()).toBe("2026-11-26");
    vi.useRealTimers();
  });

  it("formats negative pair quantities cleanly without negative remainder", () => {
    expect(formatIn(-3, "set")).toBe("-3 pairs");
    expect(formatIn(-9, "set")).toBe("-1 set 3 pairs");
  });
});
