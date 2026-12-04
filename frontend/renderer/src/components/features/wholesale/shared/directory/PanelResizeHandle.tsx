import React, { useCallback, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "@renderer/components/ui/icons";
import { cn } from "@renderer/lib/utils";

const MIN_WIDTH = 240;
const MAX_WIDTH = 480;
const KEY_STEP = 16;

const clamp = (width: number): number =>
  Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, width));

/** Shared directory sidebar width + collapse state with localStorage persistence. */
export function useDirectoryPanel(
  storageKey: string,
  defaultWidth = 300,
): {
  width: number;
  setWidth: React.Dispatch<React.SetStateAction<number>>;
  collapsed: boolean;
  toggleCollapsed: () => void;
} {
  const [width, setWidth] = useState(defaultWidth);
  const fullKey = `branchwise:panel-collapsed:${storageKey}`;
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(fullKey) === "1";
    } catch {
      return false;
    }
  });

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        if (typeof window !== "undefined") {
          window.localStorage.setItem(fullKey, next ? "1" : "0");
        }
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, [fullKey]);

  return { width, setWidth, collapsed, toggleCollapsed };
}

/** The draggable bar between a directory list and the page beside it. Arrow keys nudge it; button/double-click collapses it. */
export function PanelResizeHandle({
  label,
  width,
  onWidthChange,
  collapsed = false,
  onToggleCollapse,
}: {
  label: string;
  width: number;
  onWidthChange: (width: number | ((current: number) => number)) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}): React.JSX.Element {
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      aria-valuenow={collapsed ? 0 : width}
      tabIndex={0}
      onDoubleClick={onToggleCollapse}
      onPointerDown={(event) => {
        if (collapsed) return;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (collapsed || !event.currentTarget.hasPointerCapture(event.pointerId))
          return;
        const containerLeft =
          event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
        onWidthChange(clamp(event.clientX - containerLeft));
      }}
      onKeyDown={(event) => {
        if (collapsed) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const change = event.key === "ArrowRight" ? KEY_STEP : -KEY_STEP;
        onWidthChange((current) => clamp(current + change));
      }}
      className={cn(
        "group relative z-20 shrink-0 touch-none transition-colors focus-visible:bg-brand focus-visible:outline-none",
        collapsed
          ? "w-2.5 cursor-pointer border-r border-border bg-bg-subtle/70 hover:bg-brand-subtle/40"
          : "-mx-0.5 w-1 cursor-col-resize bg-border/40 hover:bg-brand/50",
      )}
    >
      {onToggleCollapse && (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onToggleCollapse();
          }}
          aria-label={collapsed ? "Expand list panel" : "Collapse list panel"}
          title={collapsed ? "Show list" : "Hide list"}
          className={cn(
            "absolute top-1/2 -translate-y-1/2 flex h-7 w-5 cursor-pointer items-center justify-center rounded-r-md border border-border bg-bg-base text-text-muted shadow-xs transition hover:border-brand hover:text-brand",
            collapsed
              ? "left-0 opacity-100"
              : "left-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
          )}
        >
          {collapsed ? (
            <ChevronRightIcon className="h-3.5 w-3.5" />
          ) : (
            <ChevronLeftIcon className="h-3.5 w-3.5" />
          )}
        </button>
      )}
    </div>
  );
}
