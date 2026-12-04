import { scopeWholesaleUrl } from "@renderer/lib/auth";
import { useState } from "react";
import { apiBaseUrl, type Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { DownloadIcon } from "@renderer/components/ui/icons";
import { describeDetail } from "../shared/apiClient";

type ExportFormat = "xlsx" | "csv";

const FORMATS: { id: ExportFormat; label: string; title: string }[] = [
  {
    id: "xlsx",
    label: "Export to Excel",
    title: "One Excel file with a sheet for each screen: Customers, Orders, Suppliers, Vouchers, Products and more",
  },
  {
    id: "csv",
    label: "CSV files",
    title: "A zip of plain CSV files, one per sheet",
  },
];

// The wholesale records laid out like the screens (Customers, Orders, Suppliers, Vouchers,
// Products...), in the screens' own words, so a number in the file matches the one on
// screen. The server builds the file (GET /api/wholesale/export) so its statuses and
// totals are the ones the screens show.
export function ExportDataButtons({
  session,
}: {
  session: Session;
}): React.JSX.Element {
  const showToast = useToast();
  const [busy, setBusy] = useState<ExportFormat | null>(null);

  async function download(format: ExportFormat): Promise<void> {
    setBusy(format);
    showToast("info", "Preparing export file, please wait a moment...");
    try {
      const response = await fetch(
        scopeWholesaleUrl(`${apiBaseUrl}/api/wholesale/export?format=${format}`, session),
        { headers: { Authorization: `Bearer ${session.access_token}` } },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        showToast(
          "error",
          describeDetail(body?.detail, "Could not prepare export. Please try again."),
        );
        return;
      }
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `wholesale-data-${new Date().toLocaleDateString("en-CA")}.${format === "xlsx" ? "xlsx" : "zip"}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      showToast("success", "Wholesale data downloaded.");
    } catch {
      showToast(
        "error",
        "Could not download the wholesale data. Check your connection and try again.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex items-center gap-2">
      {FORMATS.map((format) => (
        <Button
          key={format.id}
          variant="secondary"
          size="sm"
          title={format.title}
          loading={busy === format.id}
          disabled={busy !== null}
          onClick={() => void download(format.id)}
        >
          {busy === format.id ? null : <DownloadIcon className="w-4 h-4" />}
          {busy === format.id ? "Preparing…" : format.label}
        </Button>
      ))}
    </div>
  );
}
