import { describe, expect, it } from "vitest";
import { isHeavyRead, isLinkLatencySample } from "./network";
import { isTransportFailure } from "./networkFailure";

describe("isTransportFailure", () => {
  it("does not classify API or application errors as an offline connection", () => {
    expect(isTransportFailure(new Error("Request failed: 500"), false)).toBe(false);
    expect(isTransportFailure(new Error("Invalid import file"), false)).toBe(false);
  });

  it("classifies browser network failures and elapsed timeouts as offline", () => {
    expect(isTransportFailure(new TypeError("Failed to fetch"), false)).toBe(true);
    expect(isTransportFailure(new Error("request aborted"), true)).toBe(true);
  });
});

describe("isHeavyRead", () => {
  it("classifies heavy analytics/report endpoints separately from lightweight probes", () => {
    expect(isHeavyRead("http://127.0.0.1:8000/api/dashboard/cost?period=yearly")).toBe(true);
    expect(isHeavyRead("http://127.0.0.1:8000/api/dashboard/all-summary?period=yearly")).toBe(true);
    expect(isHeavyRead("http://127.0.0.1:8000/api/purchasing/recommendations?page=1")).toBe(true);
    expect(isHeavyRead("http://127.0.0.1:8000/api/inventory/low-stock?page=1")).toBe(true);
    expect(isHeavyRead("http://127.0.0.1:8000/api/imports/completeness")).toBe(true);

    expect(isHeavyRead("http://127.0.0.1:8000/api/me")).toBe(false);
    expect(isHeavyRead("http://127.0.0.1:8000/api/health/db")).toBe(false);
    expect(isHeavyRead("http://127.0.0.1:8000/api/imports/data-version")).toBe(false);
  });

  it("limits link latency meter updates to lightweight probes", () => {
    expect(isLinkLatencySample("http://127.0.0.1:8000/api/health/db")).toBe(true);
    expect(isLinkLatencySample("http://127.0.0.1:8000/api/me")).toBe(true);
    expect(isLinkLatencySample("http://127.0.0.1:8000/api/imports/data-version")).toBe(true);

    expect(isLinkLatencySample("http://127.0.0.1:8000/api/warnings?sale_days=30")).toBe(false);
    expect(isLinkLatencySample("http://127.0.0.1:8000/api/dashboard/alerts-summary")).toBe(false);
    expect(isLinkLatencySample("http://127.0.0.1:8000/api/data-overview?page=1")).toBe(false);
  });
});
