import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  apiBaseUrl,
  scopeWholesaleUrl,
  type Session,
} from "@renderer/lib/auth";
import { Button } from "@renderer/components/ui/Button";
import { invalidateWholesale } from "../shared/queryKeys";

type Product = {
  stock_code: string;
  description: string;
  barcodes: string[];
  product_groups: string[];
  price_per_pair: string;
  conversions: Record<string, number>;
  colors: Record<string, number>;
};
type Line = {
  stock_code: string;
  color: string;
  quantity: number;
  unit: string;
  price_per_pair: string;
};
type Receipt = {
  customer_name: string;
  selling_type: string;
  total: string;
  order_no?: string;
  lines: {
    stock_code: string;
    description: string;
    color: string;
    quantity: number;
    unit: string;
    quantity_pairs: number;
    price_per_unit: string;
    total: string;
  }[];
};
function SellingInvoice({
  receipt,
  soldOn,
}: {
  receipt: Receipt;
  soldOn: string;
}) {
  return (
    <div className="space-y-3">
      {" "}
      <p className="text-xs text-text-muted">
        Date: {soldOn} · Regional Warehouse (Original) · MMK
      </p>
      <div className="overflow-auto rounded border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-bg-subtle">
            <tr>
              {[
                "#",
                "Product / Description",
                "Colour",
                "Quantity",
                "Pairs",
                "Price / unit",
                "Amount",
              ].map((h) => (
                <th key={h} className="p-2">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {receipt.lines.map((l, i) => (
              <tr key={i} className="border-t border-border">
                <td className="p-2">{i + 1}</td>
                <td className="p-2">
                  <strong>{l.stock_code}</strong>
                  <br />
                  {l.description}
                </td>
                <td className="p-2">{l.color}</td>
                <td className="p-2">
                  {l.quantity} {l.unit}
                </td>
                <td className="p-2">{l.quantity_pairs}</td>
                <td className="p-2">{l.price_per_unit}</td>
                <td className="p-2">{l.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-right text-lg font-semibold">
        Total: MMK {receipt.total}
      </p>
    </div>
  );
}

export function WarehouseSelling({ session }: { session: Session }) {
  const pendingKey = `warehouse-selling-pending:${session.user.id}:${session.wholesaleBranchId ?? ""}`;
  const [recovered] = useState<null | {
    request_id: string;
    selling_type: string;
    customer_id: string;
    sold_on: string;
    lines: Line[];
  }>(() => {
    try {
      return JSON.parse(localStorage.getItem(pendingKey) ?? "null");
    } catch {
      return null;
    }
  });
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState(recovered?.selling_type ?? "pre_sale");
  const [customer, setCustomer] = useState(recovered?.customer_id ?? "");
  const [search, setSearch] = useState("");
  const [code, setCode] = useState("");
  const [color, setColor] = useState("Unspecified");
  const [quantity, setQuantity] = useState(1);
  const [unit, setUnit] = useState("pair");
  const [price, setPrice] = useState("0");
  const [lines, setLines] = useState<Line[]>(recovered?.lines ?? []);
  const [preview, setPreview] = useState<Receipt | null>(null);
  const [saved, setSaved] = useState<Receipt | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(Boolean(recovered));
  const [requestId, setRequestId] = useState(
    () => recovered?.request_id ?? crypto.randomUUID(),
  );
  const [soldOn, setSoldOn] = useState(
    recovered?.sold_on ?? new Date().toLocaleDateString("en-CA"),
  );
  const qc = useQueryClient();
  async function request<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(
      scopeWholesaleUrl(
        `${apiBaseUrl}/api/wholesale/warehouse-selling/${path}`,
        session,
      ),
      {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      },
    );
    const data = await response.json();
    if (!response.ok)
      throw Object.assign(
        new Error(
          typeof data.detail === "string"
            ? data.detail
            : JSON.stringify(data.detail),
        ),
        { status: response.status },
      );
    return data as T;
  }
  const catalog = useQuery({
    queryKey: ["warehouse-selling-catalog", session.wholesaleBranchId],
    queryFn: () =>
      request<{
        customers: { id: string; name: string }[];
        products: Product[];
      }>("catalog"),
    enabled: open,
  });
  const products = catalog.data?.products ?? [];
  const product = products.find((p) => p.stock_code === code);
  const rate = product?.conversions?.[unit] ?? (unit === "pair" ? 1 : 0);
  const total = lines.reduce(
    (sum, l) =>
      sum +
      l.quantity *
        (products.find((p) => p.stock_code === l.stock_code)?.conversions?.[
          l.unit
        ] ?? 1) *
        Number(l.price_per_pair),
    0,
  );
  function changed() {
    setPreview(null);
    setSaved(null);
    setError("");
    setRequestId(crypto.randomUUID());
  }
  function pick(value: string) {
    const p = products.find((p) => p.stock_code === value);
    setCode(value);
    setPrice(p?.price_per_pair ?? "0");
    setUnit("pair");
    setColor(
      Object.keys(p?.colors ?? {}).find((c) => (p?.colors[c] ?? 0) > 0) ??
        "Unspecified",
    );
  }
  function add() {
    if (
      !product ||
      !color.trim() ||
      quantity < 1 ||
      !Number.isInteger(quantity) ||
      !rate ||
      !price ||
      !Number.isFinite(Number(price)) ||
      Number(price) < 0
    ) {
      setError(
        "Select a product, colour, valid unit, whole quantity and price.",
      );
      return;
    }
    if (lines.some((l) => l.stock_code === code)) {
      setError(
        "This product is already listed. Remove its line to replace the quantity.",
      );
      return;
    }
    changed();
    setLines([
      ...lines,
      {
        stock_code: code,
        color: color.trim(),
        quantity,
        unit,
        price_per_pair: price,
      },
    ]);
  }
  async function submit(confirm: boolean) {
    setBusy(true);
    setError("");
    try {
      if (confirm)
        localStorage.setItem(
          pendingKey,
          JSON.stringify({
            request_id: requestId,
            selling_type: kind,
            customer_id: customer,
            sold_on: soldOn,
            branch_id: session.wholesaleBranchId ?? null,
            lines,
          }),
        );
      const result = await request<Receipt>(confirm ? "confirm" : "preview", {
        request_id: requestId,
        selling_type: kind,
        customer_id: customer,
        sold_on: soldOn,
        branch_id: session.wholesaleBranchId ?? null,
        lines,
      });
      if (confirm) {
        localStorage.removeItem(pendingKey);
        setSaved(result);
        setPreview(null);
        setUncertain(false);
        await Promise.all([invalidateWholesale(qc), catalog.refetch()]);
      } else setPreview(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
      if (confirm) {
        const status = (e as { status?: number }).status;
        const ambiguous = !status || status >= 500;
        setUncertain(ambiguous);
        if (!ambiguous) {
          localStorage.removeItem(pendingKey);
          setPreview(null);
        }
      }
    } finally {
      setBusy(false);
    }
  }
  const input = "rounded border border-border bg-bg-base p-2 text-sm";
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Selling
      </Button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Warehouse Selling"
        >
          <div className="max-h-[90vh] w-full max-w-5xl overflow-auto rounded-xl border border-border bg-bg-base p-5 text-text-primary shadow-xl space-y-4">
            <div className="flex justify-between">
              <h2 className="text-lg font-semibold">Warehouse Selling</h2>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Close
              </Button>
            </div>
            <p className="text-sm">
              Regional Warehouse (Original) · Payment recording is separate.
            </p>
            {saved ? (
              <>
                <p role="status">
                  {saved.selling_type === "pre_sale"
                    ? "Pre-Sale recorded — stock unchanged"
                    : "Sale completed — stock deducted"}{" "}
                  · {saved.order_no} · MMK {saved.total}
                </p>
                <SellingInvoice receipt={saved} soldOn={soldOn} />
                <Button
                  onClick={() => {
                    changed();
                    setLines([]);
                    setCustomer("");
                    setUncertain(false);
                  }}
                >
                  New transaction
                </Button>
              </>
            ) : (
              <>
                <fieldset disabled={busy || uncertain} className="space-y-4">
                  <div className="flex gap-2">
                    {[
                      ["pre_sale", "Pre-Sale"],
                      ["real_sale", "Real Sale"],
                    ].map(([value, label]) => (
                      <Button
                        key={value}
                        variant={kind === value ? "primary" : "secondary"}
                        onClick={() => {
                          setKind(value);
                          changed();
                        }}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  <p className="text-xs text-text-muted">
                    {kind === "pre_sale"
                      ? "Records customer demand. Does not deduct stock or complete revenue."
                      : "Checks unreserved warehouse stock and deducts it when confirmed."}
                  </p>
                  {catalog.isLoading && <p>Loading products and customers…</p>}
                  {catalog.isError && (
                    <p className="text-error">Could not load selling data.</p>
                  )}
                  <div className="flex flex-wrap gap-3">
                    <label>
                      Customer{" "}
                      <select
                        aria-label="Customer"
                        className={input}
                        value={customer}
                        onChange={(e) => {
                          setCustomer(e.target.value);
                          changed();
                        }}
                      >
                        <option value="">Select customer</option>
                        {catalog.data?.customers.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Date{" "}
                      <input
                        className={input}
                        type="date"
                        value={soldOn}
                        onChange={(e) => {
                          setSoldOn(e.target.value);
                          changed();
                        }}
                      />
                    </label>
                  </div>
                  <input
                    className={`${input} w-full`}
                    aria-label="Search products"
                    placeholder="Search product code, barcode or description"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <div className="max-h-56 overflow-auto rounded-lg border border-border">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 bg-bg-subtle">
                        <tr>
                          {[
                            "Product code",
                            "Description",
                            "Group",
                            "Available pairs",
                            "MMK / pair",
                          ].map((h) => (
                            <th key={h} className="p-2 font-medium">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {products
                          .filter((p) =>
                            [p.stock_code, p.description, ...p.barcodes].some(
                              (v) =>
                                v.toLowerCase().includes(search.toLowerCase()),
                            ),
                          )
                          .map((p) => (
                            <tr
                              key={p.stock_code}
                              className={`border-t border-border ${code === p.stock_code ? "bg-brand/10" : "hover:bg-bg-subtle"}`}
                            >
                              <td className="p-2">
                                <button
                                  className="font-semibold text-brand text-left"
                                  aria-pressed={code === p.stock_code}
                                  onClick={() => pick(p.stock_code)}
                                >
                                  {p.stock_code}
                                </button>
                              </td>
                              <td className="p-2">{p.description}</td>
                              <td className="p-2">
                                {p.product_groups.join(", ")}
                              </td>
                              <td className="p-2 tabular-nums">
                                {Object.values(p.colors)
                                  .reduce((sum, q) => sum + Math.max(0, q), 0)
                                  .toLocaleString()}
                              </td>
                              <td className="p-2 tabular-nums">
                                {Number(p.price_per_pair).toLocaleString()}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                  {product && (
                    <p className="text-xs">
                      {product.description} ·{" "}
                      {product.product_groups.join(", ")} · Unreserved stock:{" "}
                      {Object.entries(product.colors)
                        .map(([c, q]) => `${c}: ${Math.max(0, q)} pairs`)
                        .join(", ") || "No stock"}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-3">
                    <label>
                      Colour{" "}
                      <input
                        className={input}
                        list="selling-colors"
                        value={color}
                        onChange={(e) => setColor(e.target.value)}
                      />
                      <datalist id="selling-colors">
                        {Object.keys(product?.colors ?? {}).map((c) => (
                          <option key={c} value={c} />
                        ))}
                      </datalist>
                    </label>
                    <label>
                      Quantity{" "}
                      <input
                        className={`${input} w-24`}
                        type="number"
                        min="1"
                        step="1"
                        value={quantity}
                        onChange={(e) => setQuantity(Number(e.target.value))}
                      />
                    </label>
                    <label>
                      Unit{" "}
                      <select
                        className={input}
                        value={unit}
                        onChange={(e) => setUnit(e.target.value)}
                      >
                        {[
                          ["pair", "Pair"],
                          ["set", "Set"],
                          ["dozen", "Dozen"],
                        ].map(([v, l]) => (
                          <option
                            key={v}
                            value={v}
                            disabled={
                              v !== "pair" && !product?.conversions?.[v]
                            }
                          >
                            {l}
                            {v !== "pair" && !product?.conversions?.[v]
                              ? " — conversion needed"
                              : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      MMK / pair{" "}
                      <input
                        className={`${input} w-32`}
                        type="number"
                        min="0"
                        step="0.01"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                      />
                    </label>
                    <Button onClick={add}>Add product</Button>
                  </div>
                  <p className="text-xs">
                    Selected unit price: MMK{" "}
                    {(Number(price) * rate).toLocaleString()} / {unit} ·{" "}
                    {quantity * rate} pairs · Line total: MMK{" "}
                    {(Number(price) * quantity * rate).toLocaleString()}. Units
                    without confirmed conversions are unavailable.
                  </p>
                  <div className="overflow-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr>
                          {[
                            "Product",
                            "Colour",
                            "Quantity",
                            "MMK / pair",
                            "",
                          ].map((h, i) => (
                            <th className="p-2 text-left" key={i}>
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {lines.map((l, i) => (
                          <tr
                            className="border-t border-border"
                            key={l.stock_code}
                          >
                            <td className="p-2">{l.stock_code}</td>
                            <td>{l.color}</td>
                            <td>
                              {l.quantity} {l.unit}
                            </td>
                            <td>{l.price_per_pair}</td>
                            <td>
                              <Button
                                variant="secondary"
                                onClick={() => {
                                  setLines(lines.filter((_, j) => i !== j));
                                  changed();
                                }}
                              >
                                Remove
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="font-semibold">
                    Total: MMK{" "}
                    {total.toLocaleString(undefined, {
                      maximumFractionDigits: 2,
                    })}
                  </p>
                  <Button
                    disabled={!customer || !soldOn || !lines.length}
                    onClick={() => void submit(false)}
                  >
                    Preview transaction
                  </Button>
                </fieldset>
                {preview && (
                  <div className="rounded border border-border p-3 space-y-2">
                    <h3 className="font-semibold">
                      {kind === "pre_sale" ? "Pre-Sale" : "Real Sale"} preview ·{" "}
                      {preview.customer_name}
                    </h3>
                    <SellingInvoice receipt={preview} soldOn={soldOn} />
                    <Button disabled={busy} onClick={() => void submit(true)}>
                      {busy
                        ? "Saving…"
                        : kind === "pre_sale"
                          ? "Confirm Pre-Sale"
                          : "Confirm Sale"}
                    </Button>
                  </div>
                )}
                {uncertain && (
                  <Button disabled={busy} onClick={() => void submit(true)}>
                    Check / retry saved transaction
                  </Button>
                )}
                {uncertain && (
                  <p className="text-sm">
                    The result could not be confirmed. Retry the same
                    confirmation to retrieve its result safely; do not start
                    another transaction.
                  </p>
                )}
              </>
            )}
            {error && (
              <p className="text-error text-sm" role="alert">
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
