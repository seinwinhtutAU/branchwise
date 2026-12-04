import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  apiBaseUrl,
  scopeWholesaleUrl,
  type Session,
} from "@renderer/lib/auth";
import { Button } from "@renderer/components/ui/Button";
import { invalidateWholesale } from "../shared/queryKeys";

type Row = {
  stock_code: string;
  description: string;
  product_group: string;
  quantity_pairs: number;
  buying_price: string;
  selling_price: string;
};
type Preview = {
  rows: Row[];
  errors: string[];
  warnings: string[];
  fingerprint: string;
  total_pairs: number;
};
type Result = {
  id: string;
  successful_records: number;
  failed_records: number;
  total_pairs: number;
  location: string;
  filename?: string;
  opening_on?: string;
};

export function DataMigration({ session }: { session: Session }) {
  const [location, setLocation] = useState("Regional Warehouse (Original)");
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [openingOn, setOpeningOn] = useState(
    new Date().toLocaleDateString("en-CA"),
  );
  const [ack, setAck] = useState(false);
  const qc = useQueryClient();
  async function request<T>(path: string, body?: FormData): Promise<T> {
    const response = await fetch(
      scopeWholesaleUrl(
        `${apiBaseUrl}/api/wholesale/data-migration/${path}`,
        session,
      ),
      {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${session.access_token}` },
        body,
      },
    );
    const data = await response.json();
    if (!response.ok)
      throw new Error(
        typeof data.detail === "string"
          ? data.detail
          : JSON.stringify(data.detail),
      );
    return data as T;
  }
  const history = useQuery({
    queryKey: ["warehouse-migration-history", session.wholesaleBranchId],
    queryFn: () => request<Result[]>("history"),
    enabled: open,
    retry: false,
  });
  async function submit(confirm: boolean): Promise<void> {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("location", location);
      if (confirm && preview) {
        form.append("opening_on", openingOn);
        form.append("fingerprint", preview.fingerprint);
        const saved = await request<Result>("confirm", form);
        setResult(saved);
        setPreview(null);
        setAck(false);
        await Promise.all([history.refetch(), invalidateWholesale(qc)]);
      } else {
        setPreview(await request<Preview>("preview", form));
        setAck(false);
        setResult(null);
      }
    } catch (e) {
      setError(
        `${e instanceof Error ? e.message : "Request failed"}${confirm ? ". Check migration history before retrying; the import may have completed." : ""}`,
      );
      if (confirm) void history.refetch();
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Data Migration
      </Button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Warehouse Data Migration"
        >
          <div className="max-h-[90vh] w-full max-w-5xl overflow-auto rounded-xl border border-border bg-bg-base p-5 text-text-primary shadow-xl space-y-4">
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-semibold">
                Warehouse Data Migration
              </h2>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Close
              </Button>
            </div>
            <p className="text-sm">Opening Inventory · {location}</p>
            <p className="text-xs text-text-muted">
              Quantities remain pairs. Colour: Unspecified. Transportation: 0.
              Buying price ← လက်လီ; selling price ← လက်ကား ၁. No supplier
              purchase or shipment is created.
            </p>
            <label className="block text-sm">
              Destination warehouse
              <select
                className="ml-2 rounded border border-border bg-bg-base p-2"
                value={location}
                disabled={busy}
                onChange={(e) => {
                  setLocation(e.target.value);
                  setPreview(null);
                  setResult(null);
                  setError("");
                  setAck(false);
                }}
              >
                <option>Regional Warehouse (Original)</option>
                <option>Main Warehouse (Original)</option>
              </select>
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                aria-label="POS Excel file"
                type="file"
                accept=".xlsx"
                disabled={busy}
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setPreview(null);
                  setResult(null);
                  setError("");
                  setAck(false);
                }}
              />
              <label className="text-sm">
                Opening date{" "}
                <input
                  className="rounded border border-border bg-bg-base p-2"
                  type="date"
                  value={openingOn}
                  disabled={busy}
                  onChange={(e) => setOpeningOn(e.target.value)}
                />
              </label>
              <Button
                disabled={!file || busy}
                onClick={() => void submit(false)}
              >
                {busy ? "Processing…" : "Preview Excel"}
              </Button>
            </div>
            {error && (
              <p role="alert" className="text-sm text-error">
                {error}
              </p>
            )}
            {preview && (
              <>
                <p className="font-semibold">
                  {preview.rows.length} valid records ·{" "}
                  {preview.total_pairs.toLocaleString()} pairs ·{" "}
                  {preview.errors.length} validation errors
                </p>
                {preview.errors.length > 0 && (
                  <div
                    className="max-h-36 overflow-auto text-sm text-error"
                    role="alert"
                  >
                    {preview.errors.map((v, i) => (
                      <p key={i}>{v}</p>
                    ))}
                  </div>
                )}
                {preview.warnings.length > 0 && (
                  <details>
                    <summary>
                      {preview.warnings.length} warnings — review before
                      importing
                    </summary>
                    <div className="max-h-36 overflow-auto text-sm">
                      {preview.warnings.map((v, i) => (
                        <p key={i}>{v}</p>
                      ))}
                    </div>
                  </details>
                )}
                <div className="max-h-72 overflow-auto border border-border rounded">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-bg-subtle">
                      <tr>
                        {[
                          "Product",
                          "Description",
                          "Product group",
                          "Pairs",
                          "Buying / pair",
                          "Selling / pair",
                          "Colour",
                        ].map((v) => (
                          <th className="p-2" key={v}>
                            {v}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((row) => (
                        <tr
                          key={row.stock_code}
                          className="border-t border-border"
                        >
                          <td className="p-2">{row.stock_code}</td>
                          <td className="p-2">{row.description}</td>
                          <td className="p-2">{row.product_group}</td>
                          <td className="p-2">{row.quantity_pairs}</td>
                          <td className="p-2">{row.buying_price}</td>
                          <td className="p-2">{row.selling_price}</td>
                          <td className="p-2">Unspecified</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={ack}
                    onChange={(e) => setAck(e.target.checked)}
                  />
                  I reviewed the opening date, MMK prices per pair and warnings.
                  Confirming adds this stock to the connected database. Existing
                  product defaults remain unchanged.
                </label>
                <Button
                  disabled={
                    busy ||
                    !ack ||
                    !openingOn ||
                    preview.errors.length > 0 ||
                    Boolean(
                      history.data?.some((item) => item.location === location),
                    ) ||
                    !history.isSuccess
                  }
                  onClick={() => void submit(true)}
                >
                  Confirm Import
                </Button>
              </>
            )}
            {result && (
              <p role="status">
                Import completed: {result.successful_records} successful,{" "}
                {result.failed_records} failed;{" "}
                {result.total_pairs.toLocaleString()} pairs.
              </p>
            )}
            <h3 className="font-semibold">Migration history</h3>
            {history.isLoading && <p>Loading history…</p>}
            {history.isError && (
              <p className="text-error">
                Could not load history. The database migration may need to be
                installed by your developer.
              </p>
            )}
            {history.data?.length === 0 && (
              <p className="text-sm text-text-muted">
                No opening inventory imported.
              </p>
            )}
            {history.data?.map((item) => (
              <div
                key={item.id}
                className="rounded border border-border p-3 text-sm"
              >
                {item.location} · {item.filename} · {item.opening_on} ·{" "}
                {item.successful_records} successful · {item.failed_records}{" "}
                failed · {item.total_pairs.toLocaleString()} pairs
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
