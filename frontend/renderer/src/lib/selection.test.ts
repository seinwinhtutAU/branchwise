// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasTextSelection } from "./selection";

describe("hasTextSelection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns false when selection is empty or whitespace", () => {
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "   ",
    } as unknown as Selection);
    expect(hasTextSelection()).toBe(false);
  });

  it("returns true when user has selected non-empty text", () => {
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "VCH-261128-0001",
    } as unknown as Selection);
    expect(hasTextSelection()).toBe(true);
  });
});
