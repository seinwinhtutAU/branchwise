import React from "react";
import { Input } from "@renderer/components/ui/Input";
import { Select } from "@renderer/components/ui/Select";
import { todayIso } from "../shared";

export type TabDatePreset = "all" | "today" | "date";

export interface TabDateFilterValue {
  preset: TabDatePreset;
  date: string;
}

export const DEFAULT_TAB_DATE_FILTER: TabDateFilterValue = {
  preset: "all",
  date: "",
};

export function resolveDateRange(filter: TabDateFilterValue): {
  from: string | null;
  to: string | null;
} {
  if (filter.preset === "today") {
    const today = todayIso();
    return { from: today, to: today };
  }
  if (filter.preset === "date") {
    const picked = filter.date.trim() || null;
    return { from: picked, to: picked };
  }
  return { from: null, to: null };
}

export function matchesDateRange(
  isoDate: string | null | undefined,
  filter: TabDateFilterValue,
): boolean {
  if (filter.preset === "all") return true;
  const { from, to } = resolveDateRange(filter);
  if (!from && !to) return true;
  const normalized = (isoDate ?? "").slice(0, 10);
  if (!normalized) return false;
  if (from && normalized < from) return false;
  if (to && normalized > to) return false;
  return true;
}

/** Compact right-aligned date filter (All dates, Today, or single Date selection) for wholesale detail tabs. */
export function TabDateFilter({
  value,
  onChange,
  label = "Filter by date",
}: {
  value: TabDateFilterValue;
  onChange: (next: TabDateFilterValue) => void;
  label?: string;
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Select
        size="sm"
        aria-label={label}
        value={value.preset}
        onChange={(e) => {
          const nextPreset = e.target.value as TabDatePreset;
          onChange({
            preset: nextPreset,
            date:
              nextPreset === "date" && !value.date ? todayIso() : value.date,
          });
        }}
        className="h-7 w-32 text-xs"
      >
        <option value="all">All dates</option>
        <option value="today">Today</option>
        <option value="date">Select date</option>
      </Select>
      {value.preset === "date" && (
        <Input
          type="date"
          size="sm"
          aria-label="Selected date"
          value={value.date}
          onChange={(e) => onChange({ ...value, date: e.target.value })}
          className="h-7 w-34 text-xs"
        />
      )}
    </div>
  );
}
