import { describe, expect, it } from "vitest";
import { productsFromWire, type WholesaleProductWire } from "./masterDataApi";
import { canonicalColorName } from "./masterData";

describe("productsFromWire", () => {
  it("keeps stock_aliases separate from recognized_stock_codes and preserves metadata ids", () => {
    const wires: WholesaleProductWire[] = [
      {
        product_id: "prod-1",
        stock_code: "MAIN-1",
        canonical_stock_code: "MAIN-1",
        description: "Main shoe",
        product_group: "man",
        product_groups: ["man", "Summer"],
        default_unit: "set",
        default_unit_conversions: { pair: 1, set: 6, dozen: 12 },
        default_selling_price: 2000,
        default_buying_price: 1200,
        stock_aliases: ["ALT-1"],
        recognized_stock_codes: ["MAIN-1", "ALT-1", "LINKED-1"],
        active: true,
        version_id: 3,
      },
      {
        product_id: "prod-2",
        stock_code: "INACTIVE-1",
        description: "Disabled",
        product_group: "lady",
        default_unit: "set",
        default_unit_conversions: { pair: 1, set: 6, dozen: 12 },
        default_selling_price: 1000,
        default_buying_price: 500,
        active: false,
      },
    ];

    const products = productsFromWire(wires);
    expect(products).toHaveLength(1);
    expect(products[0].product_id).toBe("prod-1");
    expect(products[0].version_id).toBe(3);
    expect(products[0].stock_aliases).toEqual(["ALT-1"]);
    expect(products[0].recognized_stock_codes).toEqual(["MAIN-1", "ALT-1", "LINKED-1"]);
  });
});

describe("canonicalColorName", () => {
  it("maps grey and gray to one canonical color key", () => {
    expect(canonicalColorName("Grey")).toBe("gray");
    expect(canonicalColorName("gray")).toBe("gray");
    expect(canonicalColorName("  Black ")).toBe("black");
  });
});
