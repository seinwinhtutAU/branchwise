import React, { useState, useEffect } from "react";
import {
  ReceiptShareData,
  generateReceiptImageBlob,
  renderReceiptToCanvas,
  shareReceiptToPlatform,
} from "./receiptImageHelper";
import { ThermalReceiptSlip } from "./ThermalReceiptSlip";
import { MobileButton } from "./MobileButton";
import { useToast } from "@renderer/lib/useToast";

interface ReceiptShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  receiptData: ReceiptShareData | null;
  lang: "en" | "my";
}

export function ReceiptShareModal({
  isOpen,
  onClose,
  receiptData,
  lang,
}: ReceiptShareModalProps): React.JSX.Element | null {
  const isMy = lang === "my";
  const showToast = useToast();
  const [imageBlob, setImageBlob] = useState<Blob | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (isOpen && receiptData) {
      generateReceiptImageBlob(receiptData)
        .then((blob) => {
          if (!cancelled) setImageBlob(blob);
        })
        .catch((err) => {
          console.error("Failed to generate receipt blob", err);
        });
    } else {
      setImageBlob(null);
    }
    return () => {
      cancelled = true;
    };
  }, [isOpen, receiptData]);

  if (!isOpen || !receiptData) return null;

  const handleShare = async (platform: "save" | "copy" | "native"): Promise<void> => {
    if (!imageBlob) {
      showToast("error", isMy ? "ပြေစာပုံ ထုတ်ယူနေဆဲဖြစ်ပါသည်" : "Generating receipt image, please wait...");
      return;
    }

    try {
      const res = await shareReceiptToPlatform(imageBlob, receiptData, platform);
      if (res.success && res.message) {
        showToast("success", res.message);
      }
    } catch (err) {
      console.error("Share failed", err);
      showToast("error", isMy ? "မျှဝေရန် မအောင်မြင်ပါ" : "Failed to share receipt");
    }
  };

  const handlePrint = (): void => {
    if (!receiptData) return;
    try {
      const canvas = renderReceiptToCanvas(receiptData);
      const dataUrl = canvas.toDataURL("image/png");

      // Remove existing print iframe if any
      const existingFrame = document.getElementById("receipt-print-frame");
      if (existingFrame) {
        existingFrame.remove();
      }

      // Create hidden iframe for clean in-page printing on both mobile and desktop
      const iframe = document.createElement("iframe");
      iframe.id = "receipt-print-frame";
      iframe.style.position = "fixed";
      iframe.style.right = "0";
      iframe.style.bottom = "0";
      iframe.style.width = "0";
      iframe.style.height = "0";
      iframe.style.border = "none";
      iframe.style.visibility = "hidden";
      iframe.setAttribute("aria-hidden", "true");

      document.body.appendChild(iframe);

      const frameDoc = iframe.contentWindow?.document || iframe.contentDocument;
      if (!frameDoc || !iframe.contentWindow) {
        throw new Error("Unable to access print iframe document");
      }

      frameDoc.open();
      frameDoc.write(`
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            <title>Receipt - ${receiptData.saleNo}</title>
            <style>
              @page {
                size: 80mm auto;
                margin: 0;
              }
              @media print {
                html, body {
                  margin: 0;
                  padding: 0;
                  background: #fff;
                }
                img {
                  width: 100%;
                  max-width: 100%;
                  height: auto;
                  display: block;
                  margin: 0 auto;
                }
              }
              body {
                margin: 0;
                padding: 0;
                display: flex;
                justify-content: center;
                background: #ffffff;
              }
              img {
                width: 100%;
                max-width: 380px;
                height: auto;
                display: block;
                margin: 0 auto;
              }
            </style>
          </head>
          <body>
            <img id="receipt-img" src="${dataUrl}" alt="Receipt" />
          </body>
        </html>
      `);
      frameDoc.close();

      const triggerPrint = (): void => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch (e) {
          console.error("Print execution error", e);
        } finally {
          const cleanup = () => iframe.remove();
          iframe.contentWindow?.addEventListener?.("afterprint", cleanup, { once: true });
          // Fallback cleanup for browsers without reliable afterprint
          setTimeout(cleanup, 15000);
        }
      };

      const img = frameDoc.getElementById("receipt-img") as HTMLImageElement | null;
      if (img) {
        if (img.complete) {
          triggerPrint();
        } else {
          img.onload = () => triggerPrint();
          img.onerror = () => {
            iframe.remove();
            showToast("error", isMy ? "ပရင့်ထုတ်ရန် မအောင်မြင်ပါ" : "Failed to load receipt image for printing");
          };
        }
      } else {
        triggerPrint();
      }
    } catch (err) {
      console.error("Print failed", err);
      showToast("error", isMy ? "ပရင့်ထုတ်ရန် မအောင်မြင်ပါ" : "Failed to open print preview");
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 z-50 flex items-end justify-center animate-fade-in p-0 select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-bg-base rounded-t-3xl p-4 pb-6 space-y-3 shadow-2xl animate-slide-up border-t border-border max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Drag Handle */}
        <div className="w-10 h-1 bg-border rounded-full mx-auto shrink-0" />

        {/* Modal Topbar with Title & Icon Action Buttons (Copy, Save, Close) */}
        <div className="flex items-center justify-between pb-2 border-b border-border shrink-0">
          <div className="min-w-0 pr-2">
            <h3 className="text-base font-extrabold text-text-primary tracking-tight truncate">
              {isMy ? "ပြေစာပုံ ပေးပို့မည်" : "Send Receipt"}
            </h3>
            <p className="text-[11px] text-text-muted truncate">
              {receiptData.saleNo} · {receiptData.branchName}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Copy Image Icon Button */}
            <button
              type="button"
              onClick={() => handleShare("copy")}
              title={isMy ? "ပုံ ကူးယူမည်" : "Copy Image"}
              className="w-8 h-8 rounded-full bg-bg-subtle text-text-secondary hover:text-brand hover:bg-brand/10 flex items-center justify-center transition-colors active:scale-95"
              aria-label="Copy receipt image"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
              </svg>
            </button>

            {/* Save Image Icon Button */}
            <button
              type="button"
              onClick={() => handleShare("save")}
              title={isMy ? "ပုံ သိမ်းမည်" : "Save Image"}
              className="w-8 h-8 rounded-full bg-bg-subtle text-text-secondary hover:text-brand hover:bg-brand/10 flex items-center justify-center transition-colors active:scale-95"
              aria-label="Save receipt image"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
            </button>

            {/* Print Receipt Icon Button */}
            <button
              type="button"
              onClick={handlePrint}
              title={isMy ? "ပရင့်ထုတ်မည်" : "Print Receipt"}
              className="w-8 h-8 rounded-full bg-bg-subtle text-text-secondary hover:text-brand hover:bg-brand/10 flex items-center justify-center transition-colors active:scale-95"
              aria-label="Print receipt"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4H7v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
              </svg>
            </button>

            {/* Close (X) Button */}
            <button
              type="button"
              onClick={onClose}
              title={isMy ? "ပိတ်မည်" : "Close"}
              className="w-8 h-8 rounded-full bg-bg-subtle text-text-muted hover:text-text-primary hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center transition-colors active:scale-95 text-sm font-bold"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Receipt Slip Preview (Scrollable from top to bottom for long orders) */}
        <div className="bg-slate-100 dark:bg-[#12141a] border border-border rounded-2xl p-2.5 overflow-y-auto flex-1 min-h-0 max-h-[55vh] shadow-inner">
          <ThermalReceiptSlip data={receiptData} lang={lang} />
        </div>

        {/* Single Primary Share Receipt Button */}
        <div className="pt-2 shrink-0">
          <MobileButton
            variant="primary"
            size="lg"
            fullWidth
            onClick={() => handleShare("native")}
            icon={
              <svg className="w-5 h-5 stroke-[2.2]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
              </svg>
            }
          >
            {isMy ? "ပြေစာပုံ မျှဝေမည်" : "Share Receipt"}
          </MobileButton>
        </div>
      </div>
    </div>
  );
}
