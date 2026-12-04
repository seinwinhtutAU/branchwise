import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@renderer/components/ui/Button";
import {
  CloseIcon,
  DownloadIcon,
  PrinterIcon,
} from "@renderer/components/ui/icons";
import { useToast } from "@renderer/lib/useToast";

export interface PrintDocumentModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  filename: string;
  children: React.ReactNode;
}

export function PrintDocumentModal({
  open,
  onClose,
  title,
  filename,
  children,
}: PrintDocumentModalProps): React.JSX.Element | null {
  const showToast = useToast();
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(e: KeyboardEvent): void {
      if (e.key === "Escape") {
        if (!isExporting) onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") {
        e.preventDefault();
        window.print();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, isExporting]);

  if (!open) return null;

  async function handleSavePdf(): Promise<void> {
    if (window.api?.savePdf) {
      setIsExporting(true);
      try {
        const result = await window.api.savePdf(filename);
        if (result.success) {
          showToast("success", "PDF saved.");
          return;
        } else if (!result.cancelled && result.error) {
          showToast("error", `Could not save PDF: ${result.error}`);
        }
      } catch (err: unknown) {
        console.warn("Direct PDF export failed, falling back to system print:", err);
        // Fallback to system print dialog so the user can still save as PDF
        window.print();
      } finally {
        setIsExporting(false);
      }
    } else {
      // Browser fallback: window.print() opens print dialogue with Save as PDF option
      window.print();
    }
  }

  function handlePrint(): void {
    window.print();
  }

  return createPortal(
    <div className="print-portal-root fixed inset-0 z-50 flex flex-col bg-bg-subtle overflow-hidden print:static print:block print:w-full print:h-auto print:bg-white print:overflow-visible print:p-0 print:m-0">
      {/* Top action toolbar - Native to the app design system */}
      <header className="no-print shrink-0 flex items-center justify-between gap-4 border-b border-border bg-bg-raised px-6 py-3.5 shadow-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-subtle text-brand">
            <PrinterIcon className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-text-primary tracking-tight truncate">
              {title}
            </h2>
            <p className="mt-0.5 text-xs text-text-muted">
              Preview before printing or sending to staff
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleSavePdf}
            disabled={isExporting}
            className="gap-1.5"
            title="Export directly as PDF document"
          >
            <DownloadIcon className="h-4 w-4" />
            <span>{isExporting ? "Saving..." : "Save PDF"}</span>
          </Button>

          <Button
            variant="primary"
            size="sm"
            onClick={handlePrint}
            className="gap-1.5"
            title="Open system print dialog"
          >
            <PrinterIcon className="h-4 w-4" />
            <span>Print</span>
          </Button>

          <button
            type="button"
            disabled={isExporting}
            onClick={() => {
              if (!isExporting) onClose();
            }}
            aria-label="Close"
            className="ml-1 rounded-lg p-2 text-text-muted transition-colors hover:bg-bg-subtle hover:text-text-primary disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Fullscreen scrollable viewport matching app background with centered paper preview */}
      <div className="print-viewport flex-1 overflow-y-auto bg-bg-subtle p-4 sm:p-8 print:p-0 print:m-0 print:bg-white print:overflow-visible print:block print:w-full">
        <div className="print-document-sheet mx-auto w-full max-w-4xl min-h-full rounded-xl border border-border bg-white text-neutral-900 p-6 sm:p-10 shadow-lg mb-12 print:p-0 print:m-0 print:border-none print:shadow-none print:rounded-none print:max-w-none print:w-full print:bg-white">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
