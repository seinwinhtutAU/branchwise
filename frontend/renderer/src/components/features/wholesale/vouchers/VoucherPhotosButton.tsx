import React from "react";
import { Button } from "@renderer/components/ui/Button";
import { PlusIcon } from "@renderer/components/ui/icons";
import { getProductImageUrl } from "../masterData/masterDataApi";

export interface VoucherPhotosButtonProps {
  count: number;
  coverUrl?: string | null;
  onClick: () => void;
}

/** Compact toolbar trigger styled to match Add product, with optional cover thumbnail and count badge. */
export function VoucherPhotosButton({
  count,
  coverUrl,
  onClick,
}: VoucherPhotosButtonProps): React.JSX.Element {
  const resolvedCover = coverUrl ? (getProductImageUrl(coverUrl) ?? coverUrl) : null;
  return (
    <Button
      type="button"
      size="sm"
      onClick={onClick}
      className="h-7 gap-1 px-2.5 text-[13px]"
      title="Attach or view supplier slips, customer photos, and voucher references"
    >
      {resolvedCover ? (
        <img
          src={resolvedCover}
          alt=""
          className="h-4 w-4 rounded-xs object-cover ring-1 ring-white/40"
        />
      ) : (
        <PlusIcon className="h-3 w-3" />
      )}
      <span>Voucher photos</span>
      {count > 0 && (
        <span className="inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-white/20 px-1 text-[11px] font-bold text-white">
          {count}
        </span>
      )}
    </Button>
  );
}
