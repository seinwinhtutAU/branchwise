export interface ReceiptShareItem {
  name: string;
  boxes?: number;
  pieces?: number;
  total: number;
}

export interface ReceiptShareData {
  branchName: string;
  saleNo: string;
  orderDate: string;
  orderTime: string;
  customer?: string;
  paymentMethod: string;
  items: ReceiptShareItem[];
  subtotal: number;
  discount?: number;
  total: number;
  cashReceived?: number;
  debt?: number;
}

/**
 * Draws a professional, high-resolution thermal paper receipt on an HTML5 Canvas,
 * mirroring the exact visual style of the in-app digital thermal receipt.
 */
export function renderReceiptToCanvas(data: ReceiptShareData): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to create canvas 2D rendering context");
  }

  // 2x Retina scale for ultra-crisp thermal typography
  const scale = 2;
  const slipWidth = 380;
  const itemRowHeight = 36;
  let baseSlipHeight = 290;
  if (data.discount && data.discount > 0) baseSlipHeight += 18;
  if (data.paymentMethod === "Cash") baseSlipHeight += 18;
  if (data.debt && data.debt > 0) baseSlipHeight += 18;
  const slipHeight = baseSlipHeight + Math.max(1, data.items.length) * itemRowHeight;

  // The canvas IS the receipt: 0 outer margin, 0 gray background (clean for print and sharing)
  const canvasWidth = slipWidth;
  const canvasHeight = slipHeight;

  canvas.width = canvasWidth * scale;
  canvas.height = canvasHeight * scale;
  ctx.scale(scale, scale);

  // Pure white receipt paper across entire canvas
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  // Content coordinates
  const leftX = 20;
  const rightX = slipWidth - 20;
  const centerX = slipWidth / 2;
  let y = 28;

  // Store Header (Branch Name)
  ctx.fillStyle = "#0f172a";
  ctx.font = "900 16px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText((data.branchName || "DEMO GROCERY").toUpperCase(), centerX, y);

  y += 18;
  ctx.fillStyle = "#334155";
  ctx.font = "bold 11px -apple-system, BlinkMacSystemFont, monospace";
  ctx.fillText("RECEIPT", centerX, y);

  // Dashed divider helper
  const drawDashedDivider = (currY: number): void => {
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(leftX, currY);
    ctx.lineTo(rightX, currY);
    ctx.stroke();
    ctx.setLineDash([]);
  };

  y += 14;
  drawDashedDivider(y);

  // Meta rows (Receipt No, Date & Time, Customer, Payment)
  y += 18;
  const drawMetaRow = (label: string, value: string, boldValue = false): void => {
    ctx.fillStyle = "#475569";
    ctx.font = "11px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(label, leftX, y);

    ctx.fillStyle = "#0f172a";
    ctx.font = boldValue
      ? "bold 11px -apple-system, BlinkMacSystemFont, monospace"
      : "11px -apple-system, BlinkMacSystemFont, monospace";
    ctx.textAlign = "right";
    ctx.fillText(value, rightX, y);
    y += 18;
  };

  drawMetaRow("Receipt No:", data.saleNo, true);
  drawMetaRow("Date & Time:", `${data.orderDate}${data.orderTime ? `, ${data.orderTime}` : ""}`);
  drawMetaRow("Customer:", data.customer || "Walk-in");
  drawMetaRow("Payment:", (data.paymentMethod || "Cash").toUpperCase(), true);

  y -= 4;
  drawDashedDivider(y);

  // Table Column Header (Item & Qty, Amount)
  y += 18;
  ctx.fillStyle = "#64748b";
  ctx.font = "bold 11px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("ITEM & QTY", leftX, y);
  ctx.textAlign = "right";
  ctx.fillText("AMOUNT", rightX, y);

  y += 8;
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(leftX, y);
  ctx.lineTo(rightX, y);
  ctx.stroke();

  // Line Items
  y += 18;
  data.items.forEach((item) => {
    ctx.fillStyle = "#0f172a";
    ctx.font = "bold 12px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    const displayName = item.name.length > 24 ? `${item.name.slice(0, 22)}...` : item.name;
    ctx.fillText(displayName, leftX, y);

    ctx.textAlign = "right";
    ctx.font = "bold 12px 'JetBrains Mono', monospace";
    ctx.fillText(`${item.total.toLocaleString()} MMK`, rightX, y);

    y += 15;
    const parts: string[] = [];
    if (item.boxes && item.boxes > 0) parts.push(`${item.boxes} Box`);
    if (item.pieces && item.pieces > 0) parts.push(`${item.pieces} Pcs`);
    const qtyStr = parts.join(" ") || "1 Pc";

    ctx.fillStyle = "#64748b";
    ctx.font = "11px 'JetBrains Mono', monospace";
    ctx.textAlign = "left";
    ctx.fillText(qtyStr, leftX, y);

    y += 18;
  });

  drawDashedDivider(y);

  // Financial Summary
  y += 18;
  drawMetaRow(
    `Subtotal (${data.items.length} ${data.items.length === 1 ? "Item" : "Items"}):`,
    `${data.subtotal.toLocaleString()} MMK`
  );

  if (data.discount && data.discount > 0) {
    ctx.fillStyle = "#475569";
    ctx.font = "11px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("Discount:", leftX, y);

    ctx.fillStyle = "#059669";
    ctx.font = "bold 11px 'JetBrains Mono', monospace";
    ctx.textAlign = "right";
    ctx.fillText(`-${data.discount.toLocaleString()} MMK`, rightX, y);
    y += 18;
  }

  // Solid line above Total Paid
  y -= 4;
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(leftX, y);
  ctx.lineTo(rightX, y);
  ctx.stroke();

  y += 16;
  ctx.fillStyle = "#0f172a";
  ctx.font = "bold 12px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("Total Paid:", leftX, y);

  ctx.font = "bold 12px 'JetBrains Mono', monospace";
  ctx.textAlign = "right";
  ctx.fillText(`${data.total.toLocaleString()} MMK`, rightX, y);

  if (data.paymentMethod === "Cash") {
    drawMetaRow("Received:", `${(data.cashReceived ?? data.total).toLocaleString()} MMK`);
  }

  if (data.debt && data.debt > 0) {
    y += 18;
    ctx.fillStyle = "#e11d48";
    ctx.font = "bold 11px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("Customer Debt:", leftX, y);

    ctx.font = "bold 11px 'JetBrains Mono', monospace";
    ctx.textAlign = "right";
    ctx.fillText(`${data.debt.toLocaleString()} MMK`, rightX, y);
  }

  // Footer message
  y += 12;
  drawDashedDivider(y);

  y += 20;
  ctx.fillStyle = "#334155";
  ctx.font = "11px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("Thank you for your purchase!", centerX, y);

  return canvas;
}

/**
 * Exports canvas to PNG blob.
 */
export async function generateReceiptImageBlob(data: ReceiptShareData): Promise<Blob> {
  const canvas = renderReceiptToCanvas(data);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("Canvas blob conversion failed"));
      }
    }, "image/png");
  });
}

/**
 * Exports canvas to Data URL for direct image source.
 */
export function generateReceiptImageDataUrl(data: ReceiptShareData): string {
  const canvas = renderReceiptToCanvas(data);
  return canvas.toDataURL("image/png");
}

/**
 * Downloads image directly to client disk.
 */
export function downloadReceiptImage(blob: Blob, filename = "receipt.png"): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Copies PNG image to system clipboard.
 */
export async function copyReceiptImageToClipboard(blob: Blob): Promise<boolean> {
  const ClipboardItemCtor =
    typeof window !== "undefined"
      ? (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem
      : undefined;
  if (typeof navigator !== "undefined" && navigator.clipboard && ClipboardItemCtor) {
    try {
      const item = new ClipboardItemCtor({ "image/png": blob });
      await navigator.clipboard.write([item]);
      return true;
    } catch (err) {
      console.warn("Direct image clipboard write failed, trying text fallback", err);
    }
  }
  return false;
}

/**
 * Native web share or social deep-link triggers.
 */
export async function shareReceiptToPlatform(
  blob: Blob,
  receiptData: ReceiptShareData,
  platform: "save" | "copy" | "native"
): Promise<{ success: boolean; message: string }> {
  const filename = `${receiptData.saleNo || "receipt"}.png`;

  if (platform === "save") {
    downloadReceiptImage(blob, filename);
    return { success: true, message: "Receipt image downloaded successfully" };
  }

  if (platform === "copy") {
    const ok = await copyReceiptImageToClipboard(blob);
    if (ok) {
      return { success: true, message: "Receipt image copied to clipboard" };
    } else {
      downloadReceiptImage(blob, filename);
      return { success: true, message: "Image saved to downloads (clipboard unsupported)" };
    }
  }

  const file = new File([blob], filename, { type: "image/png" });

  if (platform === "native") {
    if (typeof navigator !== "undefined" && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: `Receipt - ${receiptData.saleNo}`,
          text: `Receipt from ${receiptData.branchName}: ${receiptData.total.toLocaleString()} MMK`,
        });
        return { success: true, message: "Receipt shared" };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") return { success: false, message: "" };
      }
    }
    // Fallback: Copy to clipboard and download
    const copied = await copyReceiptImageToClipboard(blob);
    if (copied) {
      return {
        success: true,
        message: "Receipt image copied to clipboard! Paste directly into your chat app.",
      };
    }
    downloadReceiptImage(blob, filename);
    return { success: true, message: "Receipt image downloaded" };
  }

  return { success: true, message: "Receipt processed" };
}
