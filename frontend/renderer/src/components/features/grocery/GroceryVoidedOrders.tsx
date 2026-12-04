import React, { useState } from "react";
import type { Session } from "@renderer/lib/auth";
import { groceryFetchJson } from "./groceryApi";

interface VoidRecord {
  id: number;
  kind: "purchase" | "sale";
  order_no: string | null;
  reason: string;
  voided_by: string;
  voided_at: string;
  lines: Array<Record<string, unknown>>;
}

export function GroceryVoidedOrders({ branchId, session }: { branchId: string; session: Session | null | undefined }) {
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState<VoidRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const show = async () => {
    setOpen(true); setLoading(true); setError("");
    try {
      setRecords(await groceryFetchJson<VoidRecord[]>(`/api/grocery/voided-orders?${new URLSearchParams({ branch_id: branchId })}`, session));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load voided orders.");
    } finally { setLoading(false); }
  };
  return <>
    <button type="button" onClick={show} className="min-h-[40px] rounded-lg border border-border px-3 text-xs font-semibold text-text-secondary">Voided Orders</button>
    {open && <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4">
      <section role="dialog" aria-modal="true" aria-label="Voided orders" className="max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-xl bg-bg-base p-4 text-text-primary shadow-xl">
        <div className="flex items-center justify-between gap-3"><h2 className="font-bold">Voided Orders</h2><button type="button" onClick={() => setOpen(false)} className="min-h-[40px] px-2">Close</button></div>
        <p className="text-xs text-text-muted">Latest 100 voided orders for this branch.</p>
        {loading && <p role="status">Loading…</p>}
        {error && <p role="alert">{error}</p>}
        {!loading && !error && records.length === 0 && <p className="mt-3 text-sm">No voided orders.</p>}
        {records.map((record) => <article key={record.id} className="mt-3 rounded-lg border border-border p-3 text-sm">
          <h3 className="font-semibold">{record.kind === "purchase" ? "Stock In" : "Sale"} · {record.order_no || "Unnumbered"}</h3>
          <p>Voided: {new Date(record.voided_at).toLocaleString()} · Staff ID: {record.voided_by}</p>
          <p>Reason: {record.reason}</p>
          <ul className="mt-2 list-disc pl-5">{record.lines.map((line, index) => <li key={String(line.id ?? index)}>{String(line.product_name_at_void ?? `Product #${line.product_id}`)} — {String(line.boxes_qty ?? line.boxes_sold ?? 0)} box, {String(line.pieces_qty ?? line.pieces_sold ?? 0)} pc · amount {String(line.total_landed_cost ?? line.total_amount ?? 0)}</li>)}</ul>
        </article>)}
      </section>
    </div>}
  </>;
}
