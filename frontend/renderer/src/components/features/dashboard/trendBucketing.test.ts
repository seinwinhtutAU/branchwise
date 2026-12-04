import { describe, expect, it } from "vitest";
import { aggregateTrendPoints } from "./trendBucketing";
import { dashboardUrl, decisionsUrl } from "./helpers";

function makeDailySeries(
  startIso: string,
  days: number,
  valueAt: (index: number) => number = () => 10,
): Array<{ date: string; amount: number }> {
  const [y, m, d] = startIso.split("-").map(Number);
  const start = Date.UTC(y, m - 1, d);
  return Array.from({ length: days }, (_, index) => {
    const dt = new Date(start + index * 86_400_000);
    return {
      date: dt.toISOString().slice(0, 10),
      amount: valueAt(index),
    };
  });
}

describe("aggregateTrendPoints", () => {
  it("handles empty series", () => {
    expect(aggregateTrendPoints([], () => 0)).toEqual({
      granularity: "day",
      points: [],
    });
  });

  it("keeps daily 1:1 granularity up to 90 days", () => {
    const series = makeDailySeries("2026-01-01", 90, (i) => i + 1);
    const result = aggregateTrendPoints(series, (p) => p.amount);

    expect(result.granularity).toBe("day");
    expect(result.points).toHaveLength(90);
    expect(result.points[0]).toEqual({
      date: "2026-01-01",
      endDate: "2026-01-01",
      value: 1,
      dayCount: 1,
    });
  });

  it("aggregates 91–366 days into weekly buckets with exact sum", () => {
    const series = makeDailySeries("2026-01-01", 365, (i) => (i % 7) + 1);
    const rawTotal = series.reduce((acc, p) => acc + p.amount, 0);

    const result = aggregateTrendPoints(series, (p) => p.amount);

    expect(result.granularity).toBe("week");
    expect(result.points.length).toBeGreaterThanOrEqual(52);
    expect(result.points.length).toBeLessThanOrEqual(54);
    const bucketTotal = result.points.reduce((acc, p) => acc + p.value, 0);
    const bucketDays = result.points.reduce((acc, p) => acc + p.dayCount, 0);
    expect(bucketTotal).toBe(rawTotal);
    expect(bucketDays).toBe(365);
    expect(result.points[0].date).toBe("2026-01-01");
    expect(result.points[0].endDate).toBe("2026-01-04");
  });

  it("aggregates multi-year (> 366 days) series into monthly buckets with exact sum", () => {
    const series = makeDailySeries("2025-01-01", 730, () => 25);
    const result = aggregateTrendPoints(series, (p) => p.amount);

    expect(result.granularity).toBe("month");
    expect(result.points).toHaveLength(24);
    const bucketTotal = result.points.reduce((acc, p) => acc + p.value, 0);
    expect(bucketTotal).toBe(730 * 25);
    expect(result.points[0]).toEqual({
      date: "2025-01-01",
      endDate: "2025-01-31",
      value: 31 * 25,
      dayCount: 31,
    });
  });
});

describe("dashboard & decisions URLs", () => {
  it("appends include_metrics=false only when disabled on overview", () => {
    const withDefault = dashboardUrl("overview", "b1", {
      period: "30d",
      dateFrom: "",
      dateTo: "",
    });
    const withoutMetrics = dashboardUrl(
      "overview",
      "b1",
      { period: "30d", dateFrom: "", dateTo: "" },
      { includeMetrics: false },
    );

    expect(withDefault).toContain("/api/dashboard/overview");
    expect(withDefault).not.toContain("include_metrics=false");
    expect(withoutMetrics).toContain("include_metrics=false");
    expect(withoutMetrics).toContain("branch_id=b1");
  });

  it("builds lightweight decisions URL", () => {
    const url = decisionsUrl("branch-1");
    expect(url).toContain("/api/dashboard/decisions?branch_id=branch-1");
  });
});
