import React from "react";
import { cn } from "@renderer/lib/utils";
import { useProduct } from "../masterData/masterData";
import { uniqueStockCodes } from "./products";

/** Canonical stock code with a compact, hoverable alias count for table cells. */
export function ProductCodeLabel({
  stockCode,
  displayCode,
  showAliases = true,
  className,
}: {
  stockCode: string;
  displayCode?: string;
  showAliases?: boolean;
  className?: string;
}): React.JSX.Element {
  const product = useProduct(stockCode);
  const primaryCode = product?.stock_code ?? stockCode;
  const shownCode = displayCode || primaryCode;
  const aliases = uniqueStockCodes(product?.stock_aliases ?? []).filter(
    (code) => code !== primaryCode.trim().toUpperCase(),
  );

  return (
    <span className={cn("inline-flex items-center gap-1.5 shrink-0", className)}>
      <span
        className="select-text font-mono font-bold text-[13px] text-text-primary tracking-tight"
        title={shownCode !== primaryCode ? `Main code: ${primaryCode}` : undefined}
      >
        {shownCode}
      </span>
      {showAliases && aliases.length > 0 && (
        <span
          className="rounded-md border border-border/70 bg-bg-subtle/80 px-1.5 py-0.5 text-[10px] font-medium text-text-muted select-none"
          title={`Other codes: ${aliases.join(" · ")}`}
        >
          +{aliases.length} {aliases.length === 1 ? "code" : "codes"}
        </span>
      )}
    </span>
  );
}
