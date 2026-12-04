export type TrendGranularity = "day" | "week" | "month";

export interface TrendBucketPoint {
  date: string;
  endDate: string;
  value: number;
  dayCount: number;
}

export interface AggregatedTrend {
  points: TrendBucketPoint[];
  granularity: TrendGranularity;
}

export const TREND_WEEKLY_THRESHOLD = 90;
export const TREND_MONTHLY_THRESHOLD = 366;

/** Return Monday YYYY-MM-DD for an ISO YYYY-MM-DD date string using UTC math. */
function isoWeekStart(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day)
  ) {
    return isoDate;
  }
  const utc = new Date(Date.UTC(year, month - 1, day));
  const mondayOffset = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - mondayOffset);
  return utc.toISOString().slice(0, 10);
}

/**
 * Downsample long daily trend series (> 90 points) into calendar weekly
 * buckets (91–366 days) or monthly buckets (> 366 days) while keeping sums exact.
 */
export function aggregateTrendPoints<T extends { date: string }>(
  points: readonly T[],
  getValue: (point: T) => number,
): AggregatedTrend {
  if (points.length <= TREND_WEEKLY_THRESHOLD) {
    return {
      granularity: "day",
      points: points.map((point) => ({
        date: point.date,
        endDate: point.date,
        value: getValue(point),
        dayCount: 1,
      })),
    };
  }

  const granularity: TrendGranularity =
    points.length > TREND_MONTHLY_THRESHOLD ? "month" : "week";
  const buckets = new Map<string, TrendBucketPoint>();

  for (const point of points) {
    const key =
      granularity === "month"
        ? point.date.slice(0, 7)
        : isoWeekStart(point.date);
    const value = getValue(point);
    const existing = buckets.get(key);
    if (existing) {
      existing.value += value;
      existing.dayCount += 1;
      if (point.date < existing.date) existing.date = point.date;
      if (point.date > existing.endDate) existing.endDate = point.date;
    } else {
      buckets.set(key, {
        date: point.date,
        endDate: point.date,
        value,
        dayCount: 1,
      });
    }
  }

  return {
    granularity,
    points: Array.from(buckets.values()),
  };
}
