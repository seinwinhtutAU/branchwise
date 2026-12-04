import { describe, expect, it } from "vitest";
import { buildRouteHash, parseRoute } from "./navigation";

describe("navigation route parsing and hash building", () => {
  it("parses grocery hash routes including subpages and aliases", () => {
    expect(parseRoute("#/grocery/groceryPos")).toEqual({
      workspace: "grocery",
      section: "groceryPos",
      mobileTab: null,
      isInvalid: false,
      rawPath: "grocery/groceryPos",
    });

    expect(parseRoute("#/grocery/sell")).toEqual({
      workspace: "grocery",
      section: "groceryPos",
      mobileTab: null,
      isInvalid: false,
      rawPath: "grocery/sell",
    });

    expect(parseRoute("#/grocery/stock-in")).toEqual({
      workspace: "grocery",
      section: "groceryPurchases",
      mobileTab: null,
      isInvalid: false,
      rawPath: "grocery/stock-in",
    });
  });

  it("parses mobile grocery routes", () => {
    expect(parseRoute("#/grocery/mobile/inventory")).toEqual({
      workspace: "grocery",
      section: null,
      mobileTab: "inventory",
      isInvalid: false,
      rawPath: "grocery/mobile/inventory",
    });

    expect(parseRoute("#/grocery/mobile/checkout")).toEqual({
      workspace: "grocery",
      section: null,
      mobileTab: "checkout",
      isInvalid: false,
      rawPath: "grocery/mobile/checkout",
    });
  });

  it("parses HTTP pathnames when hash is empty, but ignores file:// paths", () => {
    expect(parseRoute("", "/grocery/inventory", "https:")).toEqual({
      workspace: "grocery",
      section: "groceryInventory",
      mobileTab: null,
      isInvalid: false,
      rawPath: "grocery/inventory",
    });

    expect(parseRoute("", "/Users/app/out/renderer/index.html", "file:")).toEqual({
      workspace: null,
      section: null,
      mobileTab: null,
      isInvalid: false,
      rawPath: null,
    });
  });

  it("flags unknown top-level routes as invalid instead of redirecting to retail", () => {
    expect(parseRoute("#/unknown/page")).toEqual({
      workspace: null,
      section: null,
      mobileTab: null,
      isInvalid: true,
      rawPath: "unknown/page",
    });
  });

  it("builds canonical hash URLs", () => {
    expect(buildRouteHash("grocery", "groceryPos")).toBe("#/grocery/groceryPos");
    expect(buildRouteHash("grocery", "groceryDashboard", "inventory")).toBe("#/grocery/mobile/inventory");
    expect(buildRouteHash("retail", "dashboard")).toBe("#/retail/dashboard");
  });
});
