import React, { useMemo } from "react";
import { cn } from "@renderer/lib/utils";

function uniqueGroups(groups: string[]): string[] {
  return Array.from(
    new Map(
      groups
        .filter(Boolean)
        .map((group) => [group.trim().toLocaleLowerCase(), group.trim()]),
    ).values(),
  );
}

/** Compact selector for the inventory group of one order/voucher line. */
export function ProductGroupPicker({
  groups,
  values,
  onChange,
}: {
  groups: string[];
  values: string[];
  onChange: (groups: string[]) => void;
}): React.JSX.Element {
  const selectedGroups = uniqueGroups(values);
  const visible = useMemo(
    () => uniqueGroups([...selectedGroups, ...groups]),
    [groups, selectedGroups],
  );

  function toggleGroup(group: string): void {
    const selected = selectedGroups.some(
      (value) =>
        value.localeCompare(group, undefined, { sensitivity: "accent" }) === 0,
    );
    onChange(
      selected
        ? selectedGroups.filter(
            (value) =>
              value.localeCompare(group, undefined, { sensitivity: "accent" }) !== 0,
          )
        : [...selectedGroups, group],
    );
  }

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <p className="text-xs font-semibold text-text-muted">Product group</p>
        {selectedGroups.length === 0 && (
          <span className="text-[11px] font-medium text-warning">
            Please pick a group
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {visible.map((group) => {
          const selected = selectedGroups.some(
            (value) =>
              value.localeCompare(group, undefined, { sensitivity: "accent" }) === 0,
          );
          return (
            <button
              key={group}
              type="button"
              onClick={() => toggleGroup(group)}
              className={cn(
                "inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                selected
                  ? "border-brand/60 bg-brand-subtle text-brand font-semibold shadow-2xs"
                  : "border-border/80 bg-bg-base text-text-secondary hover:border-brand/40 hover:bg-bg-subtle",
              )}
            >
              {group}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Read-only density rule shared by catalog headers and product cells. */
export function ProductGroupSummary({ groups, className }: { groups: string[]; className?: string }): React.JSX.Element | null {
  const visible = uniqueGroups(groups);
  if (!visible.length) return null;
  const extra = visible.slice(2);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1 flex-wrap", className)}>
      {visible.slice(0, 2).map((group) => (
        <span
          key={group}
          className="truncate rounded-md border border-border/70 bg-bg-subtle/80 px-1.5 py-0.5 text-[11px] font-medium text-text-secondary"
        >
          {group}
        </span>
      ))}
      {extra.length > 0 && (
        <span
          title={extra.join(" · ")}
          className="shrink-0 rounded-md border border-border/70 bg-bg-raised px-1.5 py-0.5 text-[11px] font-medium text-text-muted"
        >
          +{extra.length}
        </span>
      )}
    </span>
  );
}
