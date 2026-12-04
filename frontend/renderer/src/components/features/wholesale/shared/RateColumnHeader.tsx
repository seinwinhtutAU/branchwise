import React, { useEffect, useRef, useState } from "react";
import { cleanDecimal, numberOfText } from "@renderer/lib/decimalText";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { Th } from "@renderer/components/ui/Table";
import { EDITABLE_COLUMN_HINT, EditMark, FloatingLayer } from "./ui";

/** A Rate heading which can set the same THB rate on every populated THB row in
 * the table. The individual rate cells remain available for exceptions. */
export function RateColumnHeader({
  defaultRate,
  affectedRows,
  onApply,
}: {
  defaultRate: number;
  affectedRows: number;
  onApply: (rate: number) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const anchorRef = useRef<HTMLButtonElement>(null);
  const parsed = numberOfText(cleanDecimal(draft));

  useEffect(() => {
    if (open) setDraft(defaultRate > 0 ? String(defaultRate) : "");
  }, [defaultRate, open]);

  return (
    <Th className="w-24 !py-1 text-right" title={EDITABLE_COLUMN_HINT}>
      <button
        ref={anchorRef}
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
        }}
        className="rounded px-1 py-0.5 hover:bg-bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        aria-expanded={open}
      >
        Rate <EditMark />
      </button>
      {open && (
        <FloatingLayer
          anchorRef={anchorRef}
          align="right"
          className="w-72 rounded-2xl border border-border/80 bg-bg-base p-3.5 text-left shadow-2xl ring-1 ring-black/[0.08] dark:ring-white/[0.12] animate-fade-in"
        >
          <div className="border-b border-border/60 pb-2.5 mb-3">
            <div className="text-[13px] font-bold text-text-primary">
              Set rate for all THB rows
            </div>
            <p className="mt-0.5 text-xs text-text-muted">
              Updates {affectedRows} existing THB{" "}
              {affectedRows === 1 ? "row" : "rows"} and their MMK amounts. New THB
              entries will use this rate too.
            </p>
          </div>
          <div className="mt-3 flex items-center gap-1.5 text-xs text-text-muted">
            <span className="whitespace-nowrap">1 THB =</span>
            <Input
              aria-label="Rate for all THB rows"
              value={draft}
              onChange={(event) => setDraft(cleanDecimal(event.target.value))}
              inputMode="decimal"
              placeholder="Rate"
              autoFocus
              size="sm"
              className="h-8 text-right font-mono"
              onKeyDown={(event) => {
                if (event.key === "Escape") setOpen(false);
                if (event.key === "Enter" && parsed > 0) {
                  onApply(parsed);
                  setOpen(false);
                }
              }}
            />
            <span className="whitespace-nowrap">MMK</span>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={parsed <= 0}
              onClick={() => {
                onApply(parsed);
                setOpen(false);
              }}
            >
              Apply to all
            </Button>
          </div>
        </FloatingLayer>
      )}
    </Th>
  );
}
