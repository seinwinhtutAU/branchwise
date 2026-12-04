import { describe, expect, it } from "vitest";
import {
  compareProductCodes,
  sortVoucherLines,
} from "./productSort";

describe("compareProductCodes", () => {
  it("sorts letters A-Z naturally", () => {
    expect(compareProductCodes("Adidas", "Nike")).toBeLessThan(0);
    expect(compareProductCodes("Nike", "Adidas")).toBeGreaterThan(0);
    expect(compareProductCodes("A2", "A10")).toBeLessThan(0);
    expect(compareProductCodes("apple", "Banana")).toBeLessThan(0);
  });

  it("places products starting with a digit AFTER A-Z", () => {
    expect(compareProductCodes("Nike", "101")).toBeLessThan(0);
    expect(compareProductCodes("101", "Nike")).toBeGreaterThan(0);
    expect(compareProductCodes("Zebra", "001")).toBeLessThan(0);
    expect(compareProductCodes("001", "Zebra")).toBeGreaterThan(0);
    expect(compareProductCodes("Air Jordan", "350 V2")).toBeLessThan(0);
    expect(compareProductCodes("350 V2", "Air Jordan")).toBeGreaterThan(0);
  });

  it("sorts digits naturally among themselves", () => {
    expect(compareProductCodes("20", "101")).toBeLessThan(0);
    expect(compareProductCodes("101", "20")).toBeGreaterThan(0);
    expect(compareProductCodes("350", "2002R")).toBeLessThan(0);
  });

  it("handles empty or null values by placing them at the bottom", () => {
    expect(compareProductCodes("", "Nike")).toBeGreaterThan(0);
    expect(compareProductCodes("Nike", "")).toBeLessThan(0);
    expect(compareProductCodes(null, "101")).toBeGreaterThan(0);
    expect(compareProductCodes("101", undefined)).toBeLessThan(0);
    expect(compareProductCodes("", "")).toBe(0);
  });
});

describe("sortVoucherLines", () => {
  const sampleLines = [
    { stock_code: "2002R" },
    { stock_code: "Air Jordan" },
    { stock_code: "350 V2" },
    { stock_code: "dunk" },
    { stock_code: "101" },
    { stock_code: "Bape" },
    { stock_code: "" },
  ];

  it("returns original array when order is none", () => {
    const result = sortVoucherLines(sampleLines, "none");
    expect(result.map((l) => l.stock_code)).toEqual([
      "2002R",
      "Air Jordan",
      "350 V2",
      "dunk",
      "101",
      "Bape",
      "",
    ]);
  });

  it("sorts A-Z first, then digits, keeping empty at end for asc", () => {
    const result = sortVoucherLines(sampleLines, "asc");
    expect(result.map((l) => l.stock_code)).toEqual([
      "Air Jordan",
      "Bape",
      "dunk",
      "101",
      "350 V2",
      "2002R",
      "",
    ]);
  });

  it("reverses order for desc while keeping empty at end", () => {
    const result = sortVoucherLines(sampleLines, "desc");
    expect(result.map((l) => l.stock_code)).toEqual([
      "2002R",
      "350 V2",
      "101",
      "dunk",
      "Bape",
      "Air Jordan",
      "",
    ]);
  });
});
