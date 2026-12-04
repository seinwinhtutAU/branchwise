import { describe, expect, it } from "vitest";
import { splitBaht, voucherBaht, type PricedLine } from "./baht";

const line = (pairs: number, ks: number, baht: number | null): PricedLine => ({
  quantity_pairs: pairs,
  unit: "set" as const,
  buying_price: ks,
  currency_code: baht ? "THB" : "MMK",
  original_buying_price: baht,
});

describe("splitBaht", () => {
  it("adds Baht entries in Baht and keeps Kyat-only entries apart", () => {
    expect(
      splitBaht([
        { amount: 13310, currency_code: "THB", original_amount: 100 },
        { amount: 500, currency_code: "MMK", original_amount: null },
        { amount: 0, currency_code: "THB", original_amount: 0 },
      ]),
    ).toEqual({ baht: 100, kyatOnly: 500 });
  });
});

describe("voucherBaht", () => {
  it("counts a line priced in Baht in Baht, per pair", () => {
    // 12 pairs at 50 baht + 6 pairs at 70 baht
    const lines = [line(12, 6655, 50), line(6, 9317, 70)];
    expect(voucherBaht(lines)).toMatchObject({ baht: 1020, kyatOnly: 0 });
  });

  it("keeps a line priced in Kyat out of the Baht total", () => {
    expect(voucherBaht([line(6, 6655, 50), line(6, 1000, null)])).toMatchObject(
      {
        baht: 300,
        kyatOnly: 6000,
      },
    );
  });

  it("takes a discount given in Baht off the Baht total as it is", () => {
    expect(
      voucherBaht([line(6, 6655, 50)], { kind: "baht", value: 5 }),
    ).toMatchObject({
      baht: 295,
      kyatDiscountNotInBaht: 0,
    });
  });

  it("takes a percentage discount off both, but cannot take a Kyat discount off Baht", () => {
    const lines = [line(6, 6655, 50)];
    expect(voucherBaht(lines, { kind: "percent", value: 10 })).toMatchObject({
      baht: 270,
    });
    expect(voucherBaht(lines, { kind: "amount", value: 500 })).toMatchObject({
      baht: 300,
      kyatDiscountNotInBaht: 500,
    });
  });

  it("deducts Kyat amount discount from kyatOnly lines before overflowing to Baht", () => {
    const mixed = [line(6, 6655, 50), line(6, 1000, null)]; // kyatOnly = 6000
    expect(voucherBaht(mixed, { kind: "amount", value: 2500 })).toMatchObject({
      baht: 300,
      kyatOnly: 3500,
      kyatDiscountNotInBaht: 0,
    });
    expect(voucherBaht(mixed, { kind: "amount", value: 7000 })).toMatchObject({
      baht: 300,
      kyatOnly: 0,
      kyatDiscountNotInBaht: 1000,
    });
  });
});
