import { describe, it, expect } from "vitest";
import { resolveGroceryImageUrl } from "./resolveGroceryImageUrl";

describe("resolveGroceryImageUrl", () => {
  it("returns empty string for nullish values", () => {
    expect(resolveGroceryImageUrl(null)).toBe("");
    expect(resolveGroceryImageUrl(undefined)).toBe("");
    expect(resolveGroceryImageUrl("")).toBe("");
  });

  it("preserves data, blob, and absolute http/https URLs unchanged", () => {
    expect(resolveGroceryImageUrl("data:image/png;base64,abc")).toBe("data:image/png;base64,abc");
    expect(resolveGroceryImageUrl("blob:http://localhost/123")).toBe("blob:http://localhost/123");
    expect(resolveGroceryImageUrl("https://cdn.example.com/a.jpg?exp=1&sig=x")).toBe(
      "https://cdn.example.com/a.jpg?exp=1&sig=x",
    );
  });

  it("prepends API base URL to relative paths and bare filenames while keeping HMAC query params", () => {
    const signed = resolveGroceryImageUrl("/api/grocery/images/products/a.png?exp=123&sig=abc");
    expect(signed.endsWith("/api/grocery/images/products/a.png?exp=123&sig=abc")).toBe(true);

    const bare = resolveGroceryImageUrl("legacy.png");
    expect(bare.endsWith("/api/grocery/images/products/legacy.png")).toBe(true);
  });
});
