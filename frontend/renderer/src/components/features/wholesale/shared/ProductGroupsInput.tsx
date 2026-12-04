import React, { useCallback, useState } from "react";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { IconButton } from "@renderer/components/ui/IconButton";
import { Input } from "@renderer/components/ui/Input";
import { CloseIcon, PlusIcon, TrashIcon } from "@renderer/components/ui/icons";
import {
  addToList,
  removeProductGroupFromList,
  useNameList,
} from "../masterData/masterData";

const SUGGESTED_PRODUCT_GROUPS = ["Man", "Lady", "Child", "Other"];

function sameGroup(left: string, right: string): boolean {
  return (
    left
      .trim()
      .localeCompare(right.trim(), undefined, { sensitivity: "accent" }) === 0
  );
}

/** A tag picker for the product catalog's flexible product groups. */
export function ProductGroupsInput({
  groups,
  onChange,
}: {
  groups: string[];
  onChange: (groups: string[]) => void;
}): React.JSX.Element {
  const [newGroup, setNewGroup] = useState("");
  const [deletingGroup, setDeletingGroup] = useState<string | null>(null);
  const [error, setError] = useState("");
  const globalGroups = useNameList("productGroups");
  const availableGroups = Array.from(
    new Map(
      [...SUGGESTED_PRODUCT_GROUPS, ...globalGroups, ...groups].map((group) => [
        group.trim().toLocaleLowerCase(),
        group,
      ]),
    ).values(),
  );

  const toggleGroup = useCallback(
    (group: string): void => {
      setError("");
      if (groups.some((entry) => sameGroup(entry, group))) {
        onChange(groups.filter((entry) => !sameGroup(entry, group)));
      } else {
        onChange([...groups, group]);
      }
    },
    [groups, onChange],
  );

  const handleAddNew = useCallback(
    async (value: string): Promise<void> => {
      const trimmed = value.trim().replace(/\s+/g, " ");
      if (!trimmed) return;
      if (trimmed.length > 60) {
        setError("Group name cannot exceed 60 characters.");
        return;
      }
      if (groups.length >= 12) {
        setError("Maximum 12 groups per product.");
        return;
      }
      if (groups.some((entry) => sameGroup(entry, trimmed))) {
        setNewGroup("");
        return;
      }
      const existing = availableGroups.find((entry) => sameGroup(entry, trimmed));
      const groupToAdd = existing ?? trimmed;
      onChange([...groups, groupToAdd]);
      setNewGroup("");
      setError("");

      if (!globalGroups.some((entry) => sameGroup(entry, groupToAdd))) {
        try {
          await addToList("productGroups", groupToAdd);
        } catch (reason) {
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not save product group.",
          );
        }
      }
    },
    [availableGroups, globalGroups, groups, onChange],
  );

  const handleDeleteGroup = useCallback(
    async (group: string): Promise<void> => {
      if (deletingGroup) return;
      setDeletingGroup(group);
      setError("");
      try {
        await removeProductGroupFromList(group);
        if (groups.some((entry) => sameGroup(entry, group))) {
          onChange(groups.filter((entry) => !sameGroup(entry, group)));
        }
      } catch (reason) {
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not delete product group.",
        );
      } finally {
        setDeletingGroup(null);
      }
    },
    [deletingGroup, groups, onChange],
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {availableGroups.map((group) => {
          const selected = groups.some((entry) => sameGroup(entry, group));
          const isBuiltIn = SUGGESTED_PRODUCT_GROUPS.some((entry) =>
            sameGroup(entry, group),
          );
          return (
            <span
              key={group}
              className={cn(
                "inline-flex items-center rounded-md border text-xs font-medium transition-colors",
                selected
                  ? "border-brand/60 bg-brand-subtle text-brand font-semibold shadow-2xs"
                  : "border-border/80 bg-bg-base text-text-secondary hover:border-brand/40 hover:bg-bg-subtle",
              )}
            >
              <button
                type="button"
                onClick={() => toggleGroup(group)}
                className="inline-flex cursor-pointer items-center gap-1 px-2.5 py-1"
              >
                {group}
                {selected && (
                  <CloseIcon className="ml-0.5 h-3 w-3 opacity-70 hover:opacity-100" />
                )}
              </button>
              {!isBuiltIn && (
                <IconButton
                  label={`Delete ${group}`}
                  size="sm"
                  variant="ghost"
                  disabled={deletingGroup === group}
                  onClick={() => void handleDeleteGroup(group)}
                  className="mr-0.5 h-5 w-5 text-text-muted hover:bg-error-subtle hover:text-error"
                >
                  <TrashIcon className="h-3 w-3" />
                </IconButton>
              )}
            </span>
          );
        })}
      </div>
      <div className="flex gap-2">
        <Input
          size="sm"
          value={newGroup}
          onChange={(event) => setNewGroup(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void handleAddNew(newGroup);
            }
          }}
          placeholder="Add a new group (e.g. Unisex, Kids)"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => void handleAddNew(newGroup)}
          disabled={!newGroup.trim()}
          className="h-8 shrink-0 gap-1.5 font-semibold text-brand border-brand/40 bg-brand-subtle/50 hover:bg-brand hover:text-white hover:border-brand shadow-xs transition-all disabled:opacity-40 disabled:pointer-events-none"
        >
          <PlusIcon className="h-3.5 w-3.5" />
          <span>Add</span>
        </Button>
      </div>
      {error && <p className="text-xs font-medium text-error">{error}</p>}
      {groups.length === 0 && (
        <p className="text-xs font-medium text-warning">
          Please pick or add at least one group for this product.
        </p>
      )}
    </div>
  );
}
