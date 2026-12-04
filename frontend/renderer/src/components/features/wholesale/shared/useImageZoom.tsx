import React, { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@renderer/lib/utils";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;

export function useImageZoom(isOpen: boolean, resetKey: number) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);

  const resetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    resetZoom();
  }, [isOpen, resetKey, resetZoom]);

  const zoomIn = useCallback(() => {
    setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + ZOOM_STEP) * 100) / 100));
  }, []);

  const zoomOut = useCallback(() => {
    setZoom((z) => {
      const next = Math.max(MIN_ZOOM, Math.round((z - ZOOM_STEP) * 100) / 100);
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const toggleDoubleClickZoom = useCallback(() => {
    setZoom((z) => {
      if (z > 1) {
        setPan({ x: 0, y: 0 });
        return 1;
      }
      return 2;
    });
  }, []);

  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    if (e.deltaY < 0) zoomIn();
    else if (e.deltaY > 0) zoomOut();
  }, [zoomIn, zoomOut]);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (zoom <= 1 || e.button !== 0) return;
      e.preventDefault();
      setIsPanning(true);
      panStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        origX: pan.x,
        origY: pan.y,
      };
    },
    [zoom, pan],
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!isPanning || !panStartRef.current) return;
      setPan({
        x: panStartRef.current.origX + (e.clientX - panStartRef.current.x),
        y: panStartRef.current.origY + (e.clientY - panStartRef.current.y),
      });
    },
    [isPanning],
  );

  const handleMouseUp = useCallback(() => {
    setIsPanning(false);
    panStartRef.current = null;
  }, []);

  return {
    zoom,
    pan,
    isPanning,
    zoomIn,
    zoomOut,
    resetZoom,
    toggleDoubleClickZoom,
    handleWheel,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
  };
}

export function ImageZoomControls({
  zoom,
  onZoomIn,
  onZoomOut,
  onReset,
}: {
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
}): React.JSX.Element {
  return (
    <div
      className="absolute bottom-2.5 right-2.5 z-20 flex items-center gap-0.5 rounded-full bg-slate-900/80 text-white border border-white/15 px-1.5 py-1 shadow-lg backdrop-blur-sm"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={onZoomOut}
        disabled={zoom <= MIN_ZOOM}
        aria-label="Zoom out"
        title="Zoom out (-)"
        className={cn(
          "flex h-6 w-6 items-center justify-center rounded-full text-sm font-bold transition-colors cursor-pointer",
          zoom <= MIN_ZOOM ? "opacity-40 cursor-not-allowed" : "hover:bg-white/15",
        )}
      >
        −
      </button>
      <button
        type="button"
        onClick={onReset}
        title="Reset zoom (0)"
        className="min-w-[2.75rem] px-1.5 h-6 rounded-full text-[11px] font-mono font-semibold hover:bg-white/15 transition-colors cursor-pointer"
      >
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        onClick={onZoomIn}
        disabled={zoom >= MAX_ZOOM}
        aria-label="Zoom in"
        title="Zoom in (+)"
        className={cn(
          "flex h-6 w-6 items-center justify-center rounded-full text-sm font-bold transition-colors cursor-pointer",
          zoom >= MAX_ZOOM ? "opacity-40 cursor-not-allowed" : "hover:bg-white/15",
        )}
      >
        +
      </button>
    </div>
  );
}
