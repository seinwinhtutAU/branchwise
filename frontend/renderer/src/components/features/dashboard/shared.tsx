import { Fragment, memo, useMemo, useState } from "react";
import { cn } from "@renderer/lib/utils";
import { Badge } from "@renderer/components/ui/Badge";
import { Button } from "@renderer/components/ui/Button";
import { Card } from "@renderer/components/ui/Card";
import { InfoLabel } from "@renderer/components/ui/InfoTooltip";
import { Input } from "@renderer/components/ui/Input";
import { Select } from "@renderer/components/ui/Select";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
} from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
// Generic dropdown-menu plumbing (open/dismiss state, portal-positioned floating panel)
// — see AppShell's collapsed branch switcher for the same pattern; it's business-agnostic
// despite living under wholesale/shared (see that file's own import for why).
import { FloatingLayer } from "@renderer/components/features/wholesale/shared/ui";
import { useDismissableMenu } from "@renderer/components/features/wholesale/shared/useDismissableMenu";
import {
  MONTH_SHORT_LABELS,
  PERIOD_OPTIONS,
  WEEKDAY_LABELS,
  addDays,
  dateRangeLabel,
  formatMonth,
  formatShortDate,
  isFutureMonth,
  mondayOf,
  monthLabel,
  parseMonth,
  toLocalIso,
  weekLabel,
  type AlertFact,
  type PeriodKey,
  type SubMetric,
} from "./helpers";
import type { PeriodRange } from "./usePeriodRange";
import {
  aggregateTrendPoints,
  type TrendBucketPoint,
  type TrendGranularity,
} from "./trendBucketing";

// Components only — plain helpers/constants/types live in ./helpers so Vite Fast
// Refresh can hot-swap this file in dev.

// Shown while a tab revalidates behind numbers that are already on screen. Deliberately
// quiet: the data below it is real and usable, it is just a minute old, so this must not
// read like an error or pull the eye away from the figures.
export function RefreshingHint({
  show,
}: {
  show: boolean;
}): React.JSX.Element | null {
  if (!show) return null;
  return (
    <p
      className="text-xs text-text-muted flex items-center gap-1.5"
      role="status"
    >
      <span className="w-1.5 h-1.5 rounded-full bg-brand animate-pulse motion-reduce:animate-none" />
      Refreshing…
    </p>
  );
}

/**
 * One measure's raw value — a measure row on the Overview tab, or a figure in an alert's
 * chip row.
 *
 * A movement gets a green/red direction arrow and a signed number — the same ▲/▼ and the
 * same colours the stat tiles use elsewhere on the dashboard, so a reader meets one
 * visual language for "this went up" across the whole app.
 *
 * The colour follows the *direction*, not whether the movement was good: on single-item
 * basket share a rise is a problem, so green means "went up" rather than "went well". The
 * score beside it, or the alert around it, is what judges.
 *
 * A movement in a percentage is shown as a plain "%", not as "percentage points" or "pp":
 * both are correct, but only one of them reads the same as every other percentage on the
 * screen, and consistency is what the business asked for here.
 */
export function MeasureValue({
  value,
  unit,
}: {
  value: number;
  unit: SubMetric["unit"];
}): React.JSX.Element {
  switch (unit) {
    case "pct_change":
    case "pct_points":
      return (
        <span
          className={cn(
            "inline-flex items-baseline gap-1",
            value >= 0 ? "text-success" : "text-error",
          )}
        >
          <span aria-hidden="true" className="text-xs">
            {value >= 0 ? "▲" : "▼"}
          </span>
          <span className="sr-only">{value >= 0 ? "up" : "down"} </span>
          {value >= 0 ? "+" : "−"}
          {Math.abs(value).toFixed(1)}%
        </span>
      );
    case "pct":
      return <>{value.toFixed(1)}%</>;
    case "days":
      return <>{Math.round(value).toLocaleString()} days</>;
    case "rate":
      return <>{value.toFixed(1)} per 100</>;
    case "count":
      return <>{Math.round(value).toLocaleString()}</>;
  }
}

/**
 * The alert's figures, laid out as labelled rows.
 *
 * This is the part the business asked for by name: not a sentence claiming the margin
 * fell, but the sales, the cost of goods, what was kept, and the margin — each with what
 * it was before and by how much it moved — so the claim can be checked rather than taken.
 * A row with no `before` is simply a fact ("Products affected · 3 of 908").
 *
 * Every value arrives preformatted from the server, next to the sentences built from the
 * same figures, so a row can never round differently from the prose beside it.
 */
// Every table in an alert panel is one of the app's own tables — the bordered container,
// the tinted header, the gridlines between cells — so a figure block here looks like the
// Sale, Inventory and Import tables the same person reads all day, and like the
// spreadsheet those numbers came out of. Capped in width on purpose: the Business Alerts
// row this panel expands inside is as wide as that page's table, and a four-column figure
// table stretched across all of it puts a label at one edge and its number at the other.
function AlertTableShell({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  // A bounded height makes this a scrollport, so a long list (35 products to count) stays
  // a fixed window with its header pinned instead of stretching the whole panel.
  return (
    <TableContainer
      className="max-w-3xl overflow-y-auto"
      style={{ maxHeight: "22rem" }}
    >
      {children}
    </TableContainer>
  );
}

/**
 * A movement's change cell: an arrow for the way it went, coloured by whether that was
 * good news.
 *
 * The two are deliberately different things. Cost of goods rising 14% is an *up* arrow —
 * that is simply what the number did — painted red, because for that figure up is the
 * wrong way. Colouring by the sign instead would tell the reader the opposite.
 */
function ChangeCell({ fact }: { fact: AlertFact }): React.JSX.Element {
  if (!fact.change) {
    // Nothing to compare against. A dash, never a zero: "0%" claims it did not move.
    return <span className="text-text-muted">—</span>;
  }
  const colour =
    fact.tone === "bad"
      ? "text-error"
      : fact.tone === "good"
        ? "text-success"
        : "text-text-muted";
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1 font-medium tabular-nums",
        colour,
      )}
    >
      {fact.direction && (
        <>
          <span aria-hidden="true" className="text-xs">
            {fact.direction === "up" ? "▲" : "▼"}
          </span>
          <span className="sr-only">
            {fact.direction === "up" ? "up" : "down"}{" "}
          </span>
        </>
      )}
      {fact.change}
    </span>
  );
}

/**
 * The movements an alert is claiming, as a table: what each figure was on the same days last year, what
 * it is now, and how far it moved.
 *
 * Named columns rather than "was → is now" on one line. The arrow said the same thing in
 * less space, but a reader had to work out which figure was which, and the values did not
 * line up under each other — which is the whole reason to put four numbers next to each
 * other in the first place. The headers stay "Same days last year"/"This period" whatever period
 * is selected: the exact days are already named above the table, and a header that
 * changed with the period ("Last 7 days") would restate them in a worse place.
 */
function AlertMovements({ facts }: { facts: AlertFact[] }): React.JSX.Element {
  return (
    <AlertTableShell>
      <Thead className="top-0">
        <Tr>
          <Th />
          <Th className="text-right">Same days last year</Th>
          <Th className="text-right">This period</Th>
          <Th className="text-right">Change</Th>
        </Tr>
      </Thead>
      <Tbody>
        {facts.map((fact) => (
          <Tr key={fact.label}>
            <Td className="text-text-muted whitespace-nowrap">{fact.label}</Td>
            <Td className="text-right tabular-nums text-text-secondary whitespace-nowrap">
              {fact.before ?? "—"}
            </Td>
            <Td className="text-right tabular-nums font-medium whitespace-nowrap">
              {fact.after}
            </Td>
            <Td className="text-right whitespace-nowrap">
              <ChangeCell fact={fact} />
            </Td>
          </Tr>
        ))}
      </Tbody>
    </AlertTableShell>
  );
}

/**
 * The facts that are not movements — "Products affected · 3 of 908" — as a two-column
 * table. No header row: the left column *is* the label, and a header over it would only
 * say "label" twice. It is tinted like a header instead, since that is the job it does —
 * the app's tables put their labels on that colour everywhere else.
 */
function AlertValues({ facts }: { facts: AlertFact[] }): React.JSX.Element {
  return (
    <AlertTableShell>
      <Tbody>
        {facts.map((fact) => (
          <Tr key={fact.label}>
            <Td className="bg-info-subtle text-text-muted whitespace-nowrap w-48">
              {fact.label}
            </Td>
            <Td className="font-medium">{fact.value}</Td>
          </Tr>
        ))}
      </Tbody>
    </AlertTableShell>
  );
}

/**
 * An alert's figures. Two tables rather than one, because the two kinds of row do not
 * share columns: a movement has a previous value and a change, a plain fact has neither,
 * and forcing them together leaves a table with two empty columns down one half.
 *
 * Most alerts produce only one of the two. Single-item baskets is the one that produces
 * both, and there the movements lead — they are what the alert is claiming.
 */
export function AlertFacts({
  facts,
}: {
  facts: AlertFact[];
}): React.JSX.Element {
  const movements = facts.filter((fact) => fact.value === undefined);
  const values = facts.filter((fact) => fact.value !== undefined);
  return (
    <div className="flex flex-col gap-3">
      {movements.length > 0 && <AlertMovements facts={movements} />}
      {values.length > 0 && <AlertValues facts={values} />}
    </div>
  );
}

// A calendar-style month picker: a button showing the selected month's day range
// ("Sep 1-23"), opening a popup with a year header and a 12-month grid — lets someone
// jump straight to any month/year rather than scrolling a long flat list, and isn't
// capped to a fixed lookback the way that list was.
function MonthPicker({
  month,
  onChange,
}: {
  month: string;
  onChange: (month: string) => void;
}): React.JSX.Element {
  const { open, setOpen, ref, toggle } = useDismissableMenu();
  const selected = parseMonth(month);
  // Reset to the selected month's year each time the popup opens, rather than
  // remembering wherever it was last left — key remounts MonthPickerGrid on every
  // open, discarding its own viewYear state.
  const [openKey, setOpenKey] = useState(0);

  return (
    <div className="relative" ref={ref}>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          if (!open) setOpenKey((k) => k + 1);
          toggle();
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="h-8 text-xs font-medium gap-1.5"
      >
        {monthLabel(month)}
      </Button>
      {open && (
        <FloatingLayer
          anchorRef={ref}
          align="left"
          className="w-56 bg-bg-base border border-border rounded-lg shadow-lg p-2 animate-fade-in"
        >
          <MonthPickerGrid
            key={openKey}
            initialYear={selected.year}
            selectedYear={selected.year}
            selectedMonthIndex0={selected.monthIndex0}
            onPick={(year, monthIndex0) => {
              onChange(formatMonth(year, monthIndex0));
              setOpen(false);
            }}
          />
        </FloatingLayer>
      )}
    </div>
  );
}

function MonthPickerGrid({
  initialYear,
  selectedYear,
  selectedMonthIndex0,
  onPick,
}: {
  initialYear: number;
  selectedYear: number;
  selectedMonthIndex0: number;
  onPick: (year: number, monthIndex0: number) => void;
}): React.JSX.Element {
  const [viewYear, setViewYear] = useState(initialYear);
  const today = new Date();

  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-2">
        <button
          type="button"
          onClick={() => setViewYear((y) => y - 1)}
          aria-label="Previous year"
          className="p-1 rounded text-text-secondary hover:bg-bg-subtle hover:text-text-primary"
        >
          <ChevronLeftIcon className="w-4 h-4" />
        </button>
        <span className="text-sm font-semibold text-text-primary">
          {viewYear}
        </span>
        <button
          type="button"
          onClick={() => setViewYear((y) => y + 1)}
          disabled={viewYear >= today.getFullYear()}
          aria-label="Next year"
          className="p-1 rounded text-text-secondary hover:bg-bg-subtle hover:text-text-primary disabled:opacity-30 disabled:pointer-events-none"
        >
          <ChevronRightIcon className="w-4 h-4" />
        </button>
      </div>
      <div className="grid grid-cols-3 gap-1">
        {MONTH_SHORT_LABELS.map((label, monthIndex0) => {
          const disabled = isFutureMonth(viewYear, monthIndex0, today);
          const selected =
            viewYear === selectedYear && monthIndex0 === selectedMonthIndex0;
          return (
            <button
              key={label}
              type="button"
              disabled={disabled}
              onClick={() => onPick(viewYear, monthIndex0)}
              className={cn(
                "h-9 rounded-md text-xs font-medium transition-colors",
                disabled
                  ? "text-text-muted/40 cursor-not-allowed"
                  : selected
                    ? "bg-brand text-white"
                    : "text-text-secondary hover:bg-bg-subtle hover:text-text-primary",
              )}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// A calendar-style week picker in the same spirit as MonthPicker: a button showing the
// selected week as its dates ("14 Sep – 20 Sep 2026"), opening a month calendar where
// clicking any day picks that day's Monday-to-Sunday week. Weeks are named by their
// dates, not by number — "week 38" means nothing to anyone in the shop.
function WeekPicker({
  week,
  onChange,
}: {
  week: string;
  onChange: (mondayIso: string) => void;
}): React.JSX.Element {
  const { open, setOpen, ref, toggle } = useDismissableMenu();
  // Reset to the selected week's month each time the popup opens (see MonthPicker).
  const [openKey, setOpenKey] = useState(0);

  return (
    <div className="relative" ref={ref}>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          if (!open) setOpenKey((k) => k + 1);
          toggle();
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="h-8 text-xs font-medium gap-1.5"
      >
        {weekLabel(week)}
      </Button>
      {open && (
        <FloatingLayer
          anchorRef={ref}
          align="left"
          className="w-64 bg-bg-base border border-border rounded-lg shadow-lg p-2 animate-fade-in"
        >
          <WeekPickerGrid
            key={openKey}
            selectedMonday={week}
            onPick={(monday) => {
              onChange(monday);
              setOpen(false);
            }}
          />
        </FloatingLayer>
      )}
    </div>
  );
}

function WeekPickerGrid({
  selectedMonday,
  onPick,
}: {
  selectedMonday: string;
  onPick: (mondayIso: string) => void;
}): React.JSX.Element {
  const todayIso = toLocalIso(new Date());
  const thisMonday = mondayOf(todayIso);
  // The first of the month being shown, as an ISO date.
  const [viewMonth, setViewMonth] = useState(
    () => `${selectedMonday.slice(0, 7)}-01`,
  );
  const view = parseMonth(viewMonth.slice(0, 7));

  // Whole Monday-to-Sunday rows covering the month, so every week can be clicked whole.
  const rows: string[][] = [];
  const lastOfMonth = addDays(
    `${formatMonth(view.year + (view.monthIndex0 === 11 ? 1 : 0), (view.monthIndex0 + 1) % 12)}-01`,
    -1,
  );
  for (
    let monday = mondayOf(viewMonth);
    monday <= lastOfMonth;
    monday = addDays(monday, 7)
  ) {
    rows.push(Array.from({ length: 7 }, (_, i) => addDays(monday, i)));
  }

  const canGoForward =
    formatMonth(view.year, view.monthIndex0) < todayIso.slice(0, 7);

  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-2">
        <button
          type="button"
          onClick={() =>
            setViewMonth(addDays(viewMonth, -1).slice(0, 7) + "-01")
          }
          aria-label="Previous month"
          className="p-1 rounded text-text-secondary hover:bg-bg-subtle hover:text-text-primary"
        >
          <ChevronLeftIcon className="w-4 h-4" />
        </button>
        <span className="text-sm font-semibold text-text-primary">
          {MONTH_SHORT_LABELS[view.monthIndex0]} {view.year}
        </span>
        <button
          type="button"
          onClick={() => setViewMonth(addDays(lastOfMonth, 1))}
          disabled={!canGoForward}
          aria-label="Next month"
          className="p-1 rounded text-text-secondary hover:bg-bg-subtle hover:text-text-primary disabled:opacity-30 disabled:pointer-events-none"
        >
          <ChevronRightIcon className="w-4 h-4" />
        </button>
      </div>
      <div className="grid grid-cols-7 px-0.5 pb-1 text-center text-[10px] font-medium text-text-muted">
        {WEEKDAY_LABELS.map((label) => (
          <span key={label}>{label.slice(0, 2)}</span>
        ))}
      </div>
      <div className="flex flex-col gap-0.5">
        {rows.map((days) => {
          const monday = days[0];
          const disabled = monday > thisMonday;
          const selected = monday === selectedMonday;
          return (
            <button
              key={monday}
              type="button"
              disabled={disabled}
              onClick={() => onPick(monday)}
              aria-label={`Week of ${dateRangeLabel(monday, days[6])}`}
              className={cn(
                "grid grid-cols-7 rounded-md py-1.5 text-center text-xs transition-colors",
                disabled
                  ? "text-text-muted/40 cursor-not-allowed"
                  : selected
                    ? "bg-brand text-white font-semibold"
                    : "text-text-secondary hover:bg-bg-subtle hover:text-text-primary",
              )}
            >
              {days.map((day) => (
                <span
                  key={day}
                  className={cn(
                    day.slice(0, 7) !== viewMonth.slice(0, 7) &&
                      !selected &&
                      "opacity-40",
                  )}
                >
                  {Number(day.slice(8))}
                </span>
              ))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function YearPicker({
  year,
  onChange,
}: {
  year: string;
  onChange: (year: string) => void;
}): React.JSX.Element {
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: 7 }, (_, index) =>
    String(currentYear - index),
  );
  return (
    <div className="w-28">
      <Select
        size="sm"
        value={year}
        onChange={(event) => onChange(event.target.value)}
        aria-label="Year"
        title="Year"
      >
        {years.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </Select>
    </div>
  );
}

// The period preset + custom range controls, shared by the Dashboard and the Business
// Alerts page. Driven by usePeriodRange, which owns the state and the settle timing.
export function PeriodControls({
  range,
  // Business Alerts relies on the default (its period control wasn't part of the
  // Dashboard's Yesterday/Monthly/Today change) — the Dashboard passes its own
  // DASHBOARD_PERIOD_OPTIONS instead.
  options = PERIOD_OPTIONS,
}: {
  range: PeriodRange;
  options?: { value: PeriodKey; label: string }[];
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <div className="w-32">
        <Select
          size="sm"
          value={range.period}
          disabled={range.hasCustomRange}
          onChange={(e) => range.setPeriod(e.target.value as PeriodKey)}
          aria-label="Period"
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>
      {range.period === "monthly" && !range.hasCustomRange && (
        <MonthPicker month={range.month} onChange={range.setMonth} />
      )}
      {range.period === "daily" && !range.hasCustomRange && (
        <div className="w-36">
          <Input
            type="date"
            size="sm"
            value={range.day}
            max={toLocalIso(new Date())}
            onChange={(e) => e.target.value && range.setDay(e.target.value)}
            aria-label="Day"
            title="Day"
          />
        </div>
      )}
      {range.period === "weekly" && !range.hasCustomRange && (
        <WeekPicker week={range.week} onChange={range.setWeek} />
      )}
      {range.period === "yearly" && !range.hasCustomRange && (
        <YearPicker year={range.year} onChange={range.setYear} />
      )}
      <span className="text-text-muted text-xs font-medium select-none">
        From
      </span>
      <div className="w-32">
        <Input
          type="date"
          size="sm"
          value={range.dateFrom}
          max={range.dateTo || undefined}
          onChange={(e) => range.setDateFrom(e.target.value)}
          aria-label="Date from"
          title="Date from"
        />
      </div>
      <span className="text-text-muted text-xs select-none">to</span>
      <div className="w-32">
        <Input
          type="date"
          size="sm"
          value={range.dateTo}
          min={range.dateFrom || undefined}
          onChange={(e) => range.setDateTo(e.target.value)}
          aria-label="Date to"
          title="Date to"
        />
      </div>
      {(range.dateFrom || range.dateTo) && (
        <Button
          variant="ghost"
          size="sm"
          onClick={range.clearCustomRange}
          className="h-8 text-xs px-2"
        >
          Clear
        </Button>
      )}
    </div>
  );
}

function DeltaBadge({
  deltaPct,
}: {
  deltaPct: number | null;
}): React.JSX.Element {
  if (deltaPct === null) {
    return <Badge>No prior data</Badge>;
  }
  const isUp = deltaPct >= 0;
  return (
    <Badge variant={isUp ? "success" : "error"}>
      {isUp ? "▲" : "▼"} {Math.abs(deltaPct).toFixed(1)}%
    </Badge>
  );
}

export function StatTile({
  label,
  description,
  value,
  deltaPct,
  previousLabel,
  sub,
}: {
  label: string;
  description?: string;
  value: string;
  // Omit deltaPct entirely for a fact that has no "previous period" to compare against.
  deltaPct?: number | null;
  previousLabel?: string;
  sub?: string;
}): React.JSX.Element {
  return (
    <Card className="flex flex-col justify-between p-3 sm:p-3.5 bg-bg-subtle border-border">
      <span className="text-[10px] sm:text-[11px] font-semibold text-text-muted uppercase tracking-wider">
        {description ? (
          <InfoLabel description={description}>{label}</InfoLabel>
        ) : (
          label
        )}
      </span>
      <div className="my-0.5">
        <span className="text-xl sm:text-2xl font-bold text-text-primary tracking-tight tabular-nums">
          {value}
        </span>
      </div>
      {deltaPct !== undefined ? (
        <div className="flex items-center gap-1.5 flex-wrap">
          <DeltaBadge deltaPct={deltaPct} />
          {previousLabel && (
            <span className="text-[10px] sm:text-[11px] text-text-muted">
              {previousLabel}
            </span>
          )}
        </div>
      ) : (
        sub && (
          <span className="text-[10px] sm:text-[11px] text-text-muted truncate">
            {sub}
          </span>
        )
      )}
    </Card>
  );
}

// A 4px-rounded top, square baseline bar — see the dataviz mark spec (marks-and-
// anatomy.md) for why the rounding is top-only rather than a plain rounded rect.
function roundedTopBarPath(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): string {
  if (h <= 0) return "";
  const radius = Math.min(r, w / 2, h);
  return `M${x},${y + h} V${y + radius} Q${x},${y} ${x + radius},${y} H${x + w - radius} Q${x + w},${y} ${x + w},${y + radius} V${y + h} Z`;
}

const TREND_CHART_WIDTH = 720;
// Dashboard tabs share this chart. A compact height keeps the daily trend useful without
// pushing the next operational card below the fold.
const TREND_CHART_HEIGHT = 104;
const TREND_BAR_MAX_WIDTH = 24;
const TREND_BAR_GAP = 3;

function trendLabelIndices(count: number): Set<number> {
  if (count <= 8) return new Set(Array.from({ length: count }, (_, i) => i));
  const last = count - 1;
  return new Set([
    0,
    Math.round(last * 0.25),
    Math.round(last * 0.5),
    Math.round(last * 0.75),
    last,
  ]);
}

export type ChartView = "bar" | "line";

// A small segmented control for switching a trend chart between its bar and line
// views — the parent tab owns the `view` state (it's a per-card preference, not
// derived from the fetched data), this just renders the control, meant to sit in a
// CardHeader's `action` slot next to the chart it controls.
export function ChartViewToggle({
  view,
  onChange,
}: {
  view: ChartView;
  onChange: (view: ChartView) => void;
}): React.JSX.Element {
  return (
    <div
      className="flex items-center gap-0.5 p-0.5 rounded-md bg-bg-raised w-fit"
      role="group"
      aria-label="Chart view"
    >
      {(["bar", "line"] as const).map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={view === option}
          onClick={() => onChange(option)}
          className={cn(
            "h-6 px-2.5 rounded text-xs font-medium capitalize transition-colors duration-150",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
            view === option
              ? "bg-bg-base text-brand shadow-xs"
              : "text-text-muted hover:text-text-secondary",
          )}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

// A single-hue (brand) daily trend chart, bar or line — sequential-by-magnitude, one
// series, so no legend box (the card title already names what's plotted). Works for
// any daily series (revenue, average sale value, ...) via `getValue`/`formatValue`.
// Both views share one hover layer (a transparent hit-rect per day, per
// dataviz/interaction.md's "the mark is the hit target"), so switching views never
// changes how you read an exact value.
interface ComputedTrendSlot {
  key: string;
  slotX: number;
  slotWidth: number;
  centerX: number;
  y: number;
  barPath: string;
  axisLabel: string | null;
  tooltipDate: string;
  formattedValue: string;
  ariaLabel: string;
}

function formatTrendAxisLabel(
  isoDate: string,
  granularity: TrendGranularity,
): string {
  if (granularity === "month") {
    const parsed = new Date(`${isoDate}T00:00:00`);
    return parsed.toLocaleDateString(undefined, {
      month: "short",
      year: "2-digit",
    });
  }
  return formatShortDate(isoDate);
}

function formatTrendBucketTooltipDate(bucket: TrendBucketPoint): string {
  if (bucket.dayCount <= 1 || bucket.date === bucket.endDate) {
    return formatShortDate(bucket.date, true);
  }
  const crossYear = bucket.date.slice(0, 4) !== bucket.endDate.slice(0, 4);
  return `${formatShortDate(bucket.date, crossYear)} – ${formatShortDate(bucket.endDate, true)}`;
}

const TrendStaticMarks = memo(function TrendStaticMarks({
  slots,
  view,
  linePath,
}: {
  slots: ComputedTrendSlot[];
  view: ChartView;
  linePath: string;
}): React.JSX.Element {
  const lastSlot = slots[slots.length - 1];
  return (
    <>
      <line
        x1={0}
        y1={TREND_CHART_HEIGHT}
        x2={TREND_CHART_WIDTH}
        y2={TREND_CHART_HEIGHT}
        stroke="var(--color-border)"
        strokeWidth={1}
      />
      {view === "line" ? (
        <>
          <path
            d={linePath}
            fill="none"
            stroke="var(--color-brand)"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {lastSlot && (
            <circle
              cx={lastSlot.centerX}
              cy={lastSlot.y}
              r={3}
              className="fill-brand"
              stroke="var(--color-bg-base)"
              strokeWidth={2}
            />
          )}
        </>
      ) : (
        slots.map((slot) => (
          <path
            key={slot.key}
            d={slot.barPath}
            className="fill-brand opacity-75"
          />
        ))
      )}
      {slots.map((slot) =>
        slot.axisLabel ? (
          <text
            key={`lbl-${slot.key}`}
            x={slot.centerX}
            y={TREND_CHART_HEIGHT + 16}
            textAnchor="middle"
            className="fill-text-muted text-[10px]"
          >
            {slot.axisLabel}
          </text>
        ) : null,
      )}
    </>
  );
});

const TrendHitTargets = memo(function TrendHitTargets({
  slots,
  onEnter,
  onLeave,
}: {
  slots: ComputedTrendSlot[];
  onEnter: (index: number) => void;
  onLeave: (index: number) => void;
}): React.JSX.Element {
  return (
    <>
      {slots.map((slot, i) => (
        <rect
          key={`hit-${slot.key}`}
          x={slot.slotX}
          y={0}
          width={slot.slotWidth}
          height={TREND_CHART_HEIGHT}
          fill="transparent"
          className="outline-none rounded-sm focus-visible:ring-2 focus-visible:ring-brand"
          tabIndex={0}
          role="button"
          aria-label={slot.ariaLabel}
          onMouseEnter={() => onEnter(i)}
          onMouseLeave={() => onLeave(i)}
          onFocus={() => onEnter(i)}
          onBlur={() => onLeave(i)}
        />
      ))}
    </>
  );
});

export function TrendChart<T extends { date: string }>({
  points,
  getValue,
  formatValue,
  ariaLabel,
  view,
}: {
  points: T[];
  getValue: (point: T) => number;
  formatValue: (value: number) => string;
  ariaLabel: string;
  view: ChartView;
}): React.JSX.Element {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const { granularity, slots, linePath } = useMemo(() => {
    const aggregated = aggregateTrendPoints(points, getValue);
    const bucketed = aggregated.points;
    if (bucketed.length === 0) {
      return {
        granularity: aggregated.granularity,
        slots: [] as ComputedTrendSlot[],
        linePath: "",
      };
    }

    const slotWidth = TREND_CHART_WIDTH / bucketed.length;
    const barWidth = Math.max(
      2,
      Math.min(TREND_BAR_MAX_WIDTH, slotWidth - TREND_BAR_GAP),
    );
    const maxValue = Math.max(...bucketed.map((b) => b.value), 0);
    const labelIndices = trendLabelIndices(bucketed.length);
    const yFor = (value: number): number =>
      maxValue > 0
        ? TREND_CHART_HEIGHT - (value / maxValue) * (TREND_CHART_HEIGHT - 8)
        : TREND_CHART_HEIGHT;

    const computedSlots: ComputedTrendSlot[] = bucketed.map((bucket, i) => {
      const slotX = i * slotWidth;
      const centerX = slotX + slotWidth / 2;
      const y = yFor(bucket.value);
      const tooltipDate = formatTrendBucketTooltipDate(bucket);
      const formattedValue = formatValue(bucket.value);
      return {
        key: `${bucket.date}-${bucket.endDate}`,
        slotX,
        slotWidth,
        centerX,
        y,
        barPath: roundedTopBarPath(
          slotX + (slotWidth - barWidth) / 2,
          y,
          barWidth,
          TREND_CHART_HEIGHT - y,
          4,
        ),
        axisLabel: labelIndices.has(i)
          ? formatTrendAxisLabel(bucket.date, aggregated.granularity)
          : null,
        tooltipDate,
        formattedValue,
        ariaLabel: `${tooltipDate}: ${formattedValue}`,
      };
    });

    const computedLinePath = computedSlots
      .map((slot, i) => `${i === 0 ? "M" : "L"}${slot.centerX},${slot.y}`)
      .join(" ");

    return {
      granularity: aggregated.granularity,
      slots: computedSlots,
      linePath: computedLinePath,
    };
  }, [points, getValue, formatValue]);

  const handleLeave = useMemo(
    () => (index: number) =>
      setHoverIndex((current) => (current === index ? null : current)),
    [],
  );

  if (slots.length === 0) {
    return <p className="text-sm text-text-muted">No data for this period.</p>;
  }

  const activeHoverIndex =
    hoverIndex !== null && hoverIndex < slots.length ? hoverIndex : null;
  const hovered = activeHoverIndex !== null ? slots[activeHoverIndex] : null;

  return (
    <div className="relative">
      {granularity !== "day" && (
        <div className="mb-1 flex justify-end">
          <span className="text-[10px] text-text-muted">
            {granularity === "week"
              ? `Weekly totals (${slots.length} weeks)`
              : `Monthly totals (${slots.length} months)`}
          </span>
        </div>
      )}
      <svg
        viewBox={`0 0 ${TREND_CHART_WIDTH} ${TREND_CHART_HEIGHT + 22}`}
        className="w-full"
        role="img"
        aria-label={ariaLabel}
      >
        <TrendStaticMarks slots={slots} view={view} linePath={linePath} />
        {hovered &&
          (view === "bar" ? (
            <path d={hovered.barPath} className="fill-brand opacity-100" />
          ) : (
            <circle
              cx={hovered.centerX}
              cy={hovered.y}
              r={4}
              className="fill-brand"
              stroke="var(--color-bg-base)"
              strokeWidth={2}
            />
          ))}
        <TrendHitTargets
          slots={slots}
          onEnter={setHoverIndex}
          onLeave={handleLeave}
        />
      </svg>
      {hovered && activeHoverIndex !== null && (
        <div
          className="pointer-events-none absolute top-0 -translate-x-1/2 -translate-y-full rounded-md border border-border bg-bg-base px-2.5 py-1.5 text-xs shadow-md whitespace-nowrap"
          style={{ left: `${((activeHoverIndex + 0.5) / slots.length) * 100}%` }}
        >
          <div className="font-medium text-text-primary">
            {hovered.formattedValue}
          </div>
          <div className="text-text-muted">{hovered.tooltipDate}</div>
        </div>
      )}
    </div>
  );
}

// One column per hour, business hours only (7am-10pm) — matches the backend's
// HEATMAP_START_HOUR/HEATMAP_END_HOUR (app/services/dashboard.py). A retail shop's
// overnight hours are always empty, so a full 24-hour grid just wastes columns on dead
// space; a sale outside this window simply has no cell to land on at all.
const HEATMAP_START_HOUR = 7;
const HEATMAP_END_HOUR = 22; // exclusive — the last column covers 21:00-22:00
const HOUR_BANDS = Array.from(
  { length: HEATMAP_END_HOUR - HEATMAP_START_HOUR },
  (_, i) => {
    const hour = HEATMAP_START_HOUR + i;
    return `${String(hour).padStart(2, "0")}-${String(hour + 1).padStart(2, "0")}`;
  },
);

// One hue, light -> dark, continuous — a sequential ramp for magnitude (see dataviz
// color-formula.md), blending the two already-approved tokens (empty-cell gray and
// brand) via color-mix() rather than a handful of flat opacity steps. Plain opacity
// steps (bg-brand/20, /40, ...) look almost identical to each other and to the empty
// gray near the low end, since they're all blending toward the same white/near-white
// surface — color-mix interpolates in OKLab, which stays perceptually even across the
// whole range, and it re-reads correctly in dark mode too since it mixes whatever the
// current theme's tokens resolve to, not a fixed hex pair.
const MIN_INTENSITY = 0.12;
function heatmapCellStyle(
  value: number,
  maxValue: number,
): React.CSSProperties {
  if (maxValue <= 0 || value <= 0) return {};
  // Every nonzero cell gets at least MIN_INTENSITY, so "some sales" is always visibly
  // distinct from "no sales" even when it's tiny next to this grid's busiest cell.
  const ratio = MIN_INTENSITY + (value / maxValue) * (1 - MIN_INTENSITY);
  return {
    backgroundColor: `color-mix(in oklab, var(--color-bg-raised), var(--color-brand) ${Math.round(ratio * 100)}%)`,
  };
}

// A weekday x hour-band grid, colored by magnitude — used for both Revenue's revenue
// concentration and Shopping Patterns' busy-hours view (transaction count), via `getValue`.
export function WeekdayHourHeatmap<
  T extends { weekday: number; hour_band: string },
>({
  cells,
  getValue,
  formatValue,
}: {
  cells: T[];
  getValue: (cell: T) => number;
  formatValue: (value: number) => string;
}): React.JSX.Element {
  const [hovered, setHovered] = useState<{
    weekday: number;
    hourBand: string;
    value: number;
  } | null>(null);
  const byKey = new Map(
    cells.map((cell) => [`${cell.weekday}:${cell.hour_band}`, getValue(cell)]),
  );
  const maxValue = Math.max(0, ...cells.map(getValue));

  return (
    <div className="flex flex-col gap-3">
      {/* A visible readout, not just the slow native `title` tooltip on each cell (which
          still stays as a keyboard/accessibility fallback below) — the value on hover
          needs to be immediately obvious, the same way the bar charts' tooltips are. */}
      <div className="h-5 text-sm text-text-secondary">
        {hovered ? (
          <>
            <span className="font-medium text-text-primary">
              {WEEKDAY_LABELS[hovered.weekday]} {hovered.hourBand}
            </span>{" "}
            — {formatValue(hovered.value)}
          </>
        ) : (
          <span className="text-text-muted">
            Hover or focus a cell to see its exact value.
          </span>
        )}
      </div>
      <div className="overflow-x-auto">
        <div
          className="inline-grid gap-0.5 min-w-[64rem]"
          style={{
            gridTemplateColumns: `3rem repeat(${HOUR_BANDS.length}, minmax(0, 1fr))`,
          }}
        >
          <div />
          {HOUR_BANDS.map((band) => (
            <div
              key={band}
              className="text-center text-[10px] text-text-muted pb-1"
            >
              {band}
            </div>
          ))}
          {WEEKDAY_LABELS.map((label, weekday) => (
            <Fragment key={label}>
              <div className="flex items-center text-xs text-text-secondary">
                {label}
              </div>
              {HOUR_BANDS.map((band) => {
                const value = byKey.get(`${weekday}:${band}`) ?? 0;
                const isHovered =
                  hovered?.weekday === weekday && hovered.hourBand === band;
                return (
                  <div
                    key={band}
                    tabIndex={0}
                    role="gridcell"
                    aria-label={`${label} ${band}: ${formatValue(value)}`}
                    title={`${label} ${band}: ${formatValue(value)}`}
                    className={cn(
                      "h-5 rounded-sm cursor-default transition-colors bg-bg-raised",
                      isHovered && "ring-2 ring-brand",
                    )}
                    style={heatmapCellStyle(value, maxValue)}
                    onMouseEnter={() =>
                      setHovered({ weekday, hourBand: band, value })
                    }
                    onMouseLeave={() => setHovered(null)}
                    onFocus={() =>
                      setHovered({ weekday, hourBand: band, value })
                    }
                    onBlur={() => setHovered(null)}
                  />
                );
              })}
            </Fragment>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2 text-xs text-text-muted">
        <span>Less</span>
        <div
          className="h-3 w-24 rounded-sm"
          style={{
            backgroundImage:
              "linear-gradient(to right, color-mix(in oklab, var(--color-bg-raised), var(--color-brand) 12%), var(--color-brand))",
          }}
        />
        <span>More</span>
      </div>
    </div>
  );
}
