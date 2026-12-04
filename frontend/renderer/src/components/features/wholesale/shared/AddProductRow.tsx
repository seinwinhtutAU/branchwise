import React, { useState } from "react";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { PlusIcon } from "@renderer/components/ui/icons";
import { addProduct, useStockCodes } from "../masterData/masterData";
import { legacyProductGroup } from "./products";

/**
 * Shown at the bottom of a product cell's popup when the stock code typed is not in the
 * product list yet. The group and description already filled in above become the new product,
 * so adding it is one click and needs no further form.
 */
export function AddProductRow({
  code,
  group,
  groups,
  description,
}: {
  code: string;
  group: string;
  groups?: string[];
  description: string;
}): React.JSX.Element | null {
  const showToast = useToast();
  const codes = useStockCodes();
  const [busy, setBusy] = useState(false);
  const wanted = code.trim().toUpperCase();
  if (!wanted || codes.some((known) => known.toUpperCase() === wanted))
    return null;

  const resolvedGroups = (groups ?? (group.trim() ? [group.trim()] : [])).filter(Boolean);
  const hasGroup = resolvedGroups.length > 0;

  async function add(): Promise<void> {
    if (busy) return;
    if (!hasGroup) {
      showToast("error", "Please select a product group above before adding.");
      return;
    }
    setBusy(true);
    try {
      await addProduct({
        stock_code: wanted,
        description: description.trim(),
        product_group: legacyProductGroup(resolvedGroups[0]),
        product_groups: resolvedGroups,
        default_unit: "set",
      });
      showToast("success", `${wanted} added to the product list.`);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not add the product.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center justify-end gap-2">
      <Button
        size="sm"
        variant="primary"
        loading={busy}
        disabled={busy || !description.trim() || !hasGroup}
        onClick={() => void add()}
        className="gap-1.5"
        title={
          !hasGroup
            ? "Pick a product group above first."
            : !description.trim()
              ? "Fill in the description first, it is saved with the product."
              : undefined
        }
      >
        <PlusIcon className="h-3.5 w-3.5" />
        Add product
      </Button>
    </div>
  );
}
