import { describe, expect, test } from "vitest";
import { isValidDateString, shiftDateString } from "./dateUtils";

describe("grocery mobile dateUtils", () => {
  test("validates YYYY-MM-DD calendar dates strictly", () => {
    expect(isValidDateString("2026-11-22")).toBe(true);
    expect(isValidDateString("2024-02-29")).toBe(true); // leap year
    expect(isValidDateString("2025-02-29")).toBe(false); // non-leap year
    expect(isValidDateString("2026-13-01")).toBe(false);
    expect(isValidDateString("not-a-date")).toBe(false);
    expect(isValidDateString("")).toBe(false);
  });

  test("shifts valid dates across month/year boundaries cleanly", () => {
    expect(shiftDateString("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftDateString("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDateString("invalid", 1)).toBeNull();
  });
});
