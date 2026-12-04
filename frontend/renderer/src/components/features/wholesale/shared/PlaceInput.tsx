import React, { useMemo } from "react";
import { useToast } from "@renderer/lib/useToast";
import { SuggestInput, type SuggestionEntry } from "./formFields";
import {
  addToList,
  useNameList,
  useReceivingPlaces,
  useRoutePlaces,
  useWarehousePlaces,
} from "../masterData/masterData";

export type PlaceRole = "stop" | "gate" | "warehouse";

export interface PlaceInputProps
  extends Omit<
    React.ComponentProps<typeof SuggestInput>,
    "suggestions" | "onAddNew" | "addLabel"
  > {
  /** Restrict suggestions to places marked with this role (multi-role places appear in each). */
  role?: PlaceRole;
  /** Custom extra action rendered to the right of the input label */
  headerAction?: React.ReactNode;
  /** Names left out of choices */
  exclude?: string[];
  /** Shows these names first in recency order before the remaining places */
  prioritize?: readonly string[];
  /** Optional extra names to offer alongside saved places */
  alsoSuggest?: readonly string[];
  /** Custom badge shown next to prioritized entries (optional) */
  prioritizeBadge?: string;
  /** Custom label for adding a new place */
  addLabel?: string;
}

/**
 * Unified picker for any physical place (route stop, receiving gate, or warehouse destination).
 * All places live in one shared directory without permanent Gate vs Warehouse classification;
 * contextual `prioritize` hints float recently used places for the current role to the top.
 */
export function PlaceInput({
  role,
  headerAction,
  exclude,
  prioritize,
  alsoSuggest,
  prioritizeBadge,
  addLabel,
  footer,
  label,
  value,
  onChange,
  ...restProps
}: PlaceInputProps): React.JSX.Element {
  const showToast = useToast();
  const allPlaces = useNameList("places");
  const routePlaces = useRoutePlaces();
  const receivingPlaces = useReceivingPlaces();
  const warehousePlaces = useWarehousePlaces();

  const rolePlaces = useMemo(() => {
    if (role === "gate") return receivingPlaces;
    if (role === "warehouse") return warehousePlaces;
    if (role === "stop") return routePlaces;
    return allPlaces;
  }, [role, allPlaces, routePlaces, receivingPlaces, warehousePlaces]);

  const suggestions: SuggestionEntry[] = useMemo(() => {
    const excludeSet = new Set(
      (exclude ?? []).map((name) => name.trim().toLowerCase()),
    );
    const byLower = new Map<string, string>();
    for (const raw of rolePlaces) {
      const clean = raw.trim();
      const low = clean.toLowerCase();
      if (!clean || excludeSet.has(low) || byLower.has(low)) continue;
      byLower.set(low, clean);
    }

    const seen = new Set<string>();
    const entries: SuggestionEntry[] = [];

    for (const raw of prioritize ?? []) {
      const clean = raw.trim();
      const low = clean.toLowerCase();
      if (!clean || excludeSet.has(low) || seen.has(low)) continue;
      if (role && !byLower.has(low)) continue;
      seen.add(low);
      const canonical = byLower.get(low) ?? clean;
      entries.push(
        prioritizeBadge
          ? { value: canonical, badge: prioritizeBadge }
          : canonical,
      );
    }

    for (const raw of alsoSuggest ?? []) {
      const clean = raw.trim();
      const low = clean.toLowerCase();
      if (!clean || excludeSet.has(low) || seen.has(low)) continue;
      if (role && !byLower.has(low)) continue;
      seen.add(low);
      entries.push(byLower.get(low) ?? clean);
    }

    for (const [, clean] of byLower) {
      const low = clean.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      entries.push(clean);
    }

    return entries;
  }, [rolePlaces, role, exclude, prioritize, alsoSuggest, prioritizeBadge]);

  const resolvedLabel = label ? (
    headerAction ? (
      <span className="flex w-full items-center justify-between">
        <span>{label}</span>
        {headerAction}
      </span>
    ) : (
      label
    )
  ) : undefined;

  return (
    <SuggestInput
      {...restProps}
      value={value}
      onChange={onChange}
      label={resolvedLabel}
      suggestions={suggestions}
      revertOnCancel
      addLabel={addLabel ?? "Add new place"}
      onAddNew={async (name) => {
        try {
          const added = await addToList("places", name, {
            is_route_place: role === "stop" || !role,
            is_receiving_gate: role === "gate",
            is_warehouse: role === "warehouse",
          });
          showToast("success", `Added place “${added}”.`);
          onChange(added);
          return added;
        } catch (err: unknown) {
          showToast(
            "error",
            err instanceof Error ? err.message : "Could not add place.",
          );
          throw err;
        }
      }}
      footer={footer}
    />
  );
}
