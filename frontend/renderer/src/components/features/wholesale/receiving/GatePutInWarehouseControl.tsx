import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { ChevronLeftIcon, PackageIcon, SearchIcon } from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { ProductCell } from "../shared/ProductCell";
import { ChipsWithTotal } from "../shared/ChipsWithTotal";
import { PlaceInput } from "../shared/PlaceInput";
import { PresetColorPicker } from "../orders/PresetColorPicker";
import { PopupCell } from "./PopupCell";
import { HistoryTabs } from "../shared/directory/HistoryTabs";
import { ReceivingWarehouseHistoryTable } from "./ReceivingWarehouseHistoryTable";
import { useRecentPlaceRoles } from "../masterData/masterData";
import { serializeColorPairs } from "../inventory/stock";
import { colorQtyProblem, parseColorQty, todayIso } from "../shared/shared";
import { formatSets, toPairs } from "../shared/units";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesaleReceivings,
} from "../shared/queryKeys";
import {
  createStockTransfer,
  gateStockPoolUrl,
  type GateStockPool,
} from "../vouchers/stockTransfersApi";

export function GateStockInPage({
  session,
  gate,
  onBack,
}: {
  session: Session;
  gate: string;
  onBack: () => void;
}): React.JSX.Element {
  const showToast = useToast();
  const queryClient = useQueryClient();
  const recentPlaces = useRecentPlaceRoles(session);
  const [sourceGate, setSourceGate] = useState(gate);
  const [warehousePick, setWarehousePick] = useState<string | null>(null);
  const [moveDate, setMoveDate] = useState(() => todayIso());
  const [activeTab, setActiveTab] = useState<"products" | "history">(
    "products",
  );
  const [historyPage, setHistoryPage] = useState(1);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [selectedCodes, setSelectedCodes] = useState<Set<string>>(
    () => new Set(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [productSearch, setProductSearch] = useState("");
  const poolQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.pool, "gate", sourceGate.trim()],
    queryFn: () =>
      fetchJson<GateStockPool>(gateStockPoolUrl(sourceGate.trim()), session),
    enabled: Boolean(sourceGate.trim()),
    staleTime: 0,
  });
  const products = (poolQuery.data?.products ?? []).filter((p) =>
    Object.values(p.left_pairs).some((pairs) => pairs > 0),
  );
  const warehouse =
    warehousePick ??
    poolQuery.data?.transfers?.[0]?.to_location ??
    recentPlaces.warehouses[0] ??
    "";

  async function submit(): Promise<void> {
    if (!sourceGate.trim()) {
      setError("Choose a gate.");
      return;
    }
    if (!warehouse.trim()) {
      setError("Choose a warehouse.");
      return;
    }
    if (!moveDate) {
      setError("Choose a date.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const refreshed = await poolQuery.refetch();
      if (refreshed.isError || !refreshed.data)
        throw new Error("Could not refresh gate stock. Please try again.");
      const lines: {
        stock_code: string;
        color_breakdown: string;
        unit: "set";
      }[] = [];
      for (const [code, breakdown] of Object.entries(draft)) {
        if (!breakdown.trim()) continue;
        const problem = colorQtyProblem(breakdown);
        if (problem) throw new Error(`${code}: ${problem}`);
        const product = refreshed.data.products.find(
          (p) => p.stock_code === code,
        );
        if (!product)
          throw new Error(`${code} is no longer available at this gate.`);
        const selected: Record<string, number> = {};
        for (const entry of parseColorQty(breakdown)) {
          const color = entry.color.trim().toLowerCase();
          const pairs = toPairs(
            entry.qty,
            entry.unit ?? "set",
            product.unit_conversions,
          );
          selected[color] = (selected[color] ?? 0) + pairs;
        }
        for (const [color, pairs] of Object.entries(selected)) {
          if (!Number.isSafeInteger(pairs) || pairs <= 0)
            throw new Error(`Enter a positive quantity for ${code} ${color}.`);
          if (pairs > (product.left_pairs[color] ?? 0))
            throw new Error(
              `${code} ${color} now has only ${formatSets(product.left_pairs[color] ?? 0, product.unit_conversions)} available. Please review your selection.`,
            );
        }
        if (Object.keys(selected).length)
          lines.push({
            stock_code: code,
            color_breakdown: serializeColorPairs(
              selected,
              product.unit_conversions?.set,
            ),
            unit: "set",
          });
      }
      if (!lines.length) {
        setError("Choose at least one product and color to stock in.");
        return;
      }
      await createStockTransfer(session, {
        source_kind: "gate",
        from_location: sourceGate.trim(),
        to_location: warehouse.trim(),
        moved_on: moveDate,
        note: "",
        auto_confirm: true,
        lines,
      });
      await invalidateWholesaleReceivings(queryClient);
      showToast(
        "success",
        `Stock moved from ${sourceGate.trim()} to ${warehouse.trim()}.`,
      );
      onBack();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not move to warehouse.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="-mx-3.5 -mt-3 -mb-3 flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden bg-bg-base text-text-primary sm:-mx-4.5 sm:-mt-3.5 sm:-mb-3.5">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-3 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <Button
            size="sm"
            variant="ghost"
            aria-label="Back to receiving"
            disabled={saving}
            onClick={onBack}
          >
            <ChevronLeftIcon className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-lg font-bold">Stock in warehouse</h1>
            <p className="text-xs text-text-muted">Saved receiving stock</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {activeTab === "products" && (
            <Button
              variant="primary"
              loading={saving}
              disabled={
                !sourceGate.trim() ||
                poolQuery.isLoading ||
                poolQuery.isError ||
                products.length === 0
              }
              onClick={() => void submit()}
            >
              Stock in warehouse
            </Button>
          )}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full sm:w-52">
              <PlaceInput
                role="gate"
                label="Gate"
                prioritize={recentPlaces.gates}
                value={sourceGate}
                disabled={saving}
                placeholder="Choose gate"
                onChange={(value) => {
                  setSourceGate(value);
                  setHistoryPage(1);
                  setDraft({});
                  setSelectedCodes(new Set());
                  setWarehousePick(null);
                  setError(null);
                }}
              />
            </div>
            {activeTab === "products" && (
              <>
                <span
                  aria-hidden="true"
                  className="hidden h-10 items-center text-text-muted sm:flex"
                >
                  →
                </span>
                <div className="w-full sm:w-52">
                  <PlaceInput
                    role="warehouse"
                    label="Warehouse"
                    prioritize={recentPlaces.warehouses}
                    value={warehouse}
                    onChange={setWarehousePick}
                    disabled={saving}
                    placeholder="Choose or type warehouse"
                  />
                </div>
                <div className="w-full sm:w-44">
                  <Input
                    label="Stock in date"
                    type="date"
                    value={moveDate}
                    disabled={saving}
                    onChange={(e) => setMoveDate(e.target.value)}
                  />
                </div>
              </>
            )}
          </div>
          <HistoryTabs
            ariaLabel="Warehouse stock tabs"
            idPrefix="warehouse-stock"
            panelId="warehouse-stock-panel"
            tabs={[
              { id: "products", label: "To stock in", count: products.length },
              {
                id: "history",
                label: "Warehouse History",
                count: poolQuery.data?.transfers?.length ?? 0,
              },
            ]}
            active={activeTab}
            onChange={setActiveTab}
            right={
              activeTab === "products" &&
              products.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={saving}
                  onClick={() => {
                    setDraft((previous) => {
                      const next = { ...previous };
                      for (const product of products) {
                        if (
                          selectedCodes.size === 0 ||
                          selectedCodes.has(product.stock_code)
                        ) {
                          next[product.stock_code] = serializeColorPairs(
                            product.left_pairs,
                            product.unit_conversions?.set,
                          );
                        }
                      }
                      return next;
                    });
                  }}
                >
                  {selectedCodes.size
                    ? `Fill selected (${selectedCodes.size})`
                    : "Fill all ready"}
                </Button>
              )
            }
          />
          <div
            id="warehouse-stock-panel"
            role="tabpanel"
            aria-labelledby={`warehouse-stock-${activeTab}`}
            className="space-y-4"
          >
            {activeTab === "history" ? (
              !sourceGate.trim() ? (
                <p className="text-sm text-text-muted">
                  Choose a gate to see warehouse history.
                </p>
              ) : poolQuery.isError ? (
                <p role="alert" className="text-sm text-error">
                  Could not load warehouse history.
                </p>
              ) : (
                <ReceivingWarehouseHistoryTable
                  session={session}
                  gate={sourceGate.trim()}
                  transfers={poolQuery.data?.transfers ?? []}
                  loading={poolQuery.isLoading}
                  page={historyPage}
                  onPageChange={setHistoryPage}
                  onDeleted={() => void poolQuery.refetch()}
                  embedded
                />
              )
            ) : (
              <>
                {!sourceGate.trim() ? (
                  <div className="flex min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-8 text-center">
                    <PackageIcon className="mb-2 h-6 w-6 text-text-muted" />
                    <p className="text-sm font-semibold text-text-primary">
                      Choose a gate
                    </p>
                    <p className="mt-1 text-xs text-text-muted">
                      Select a gate above to see goods available to stock in.
                    </p>
                  </div>
                ) : poolQuery.isLoading ? (
                  <p className="text-sm text-text-muted">
                    Loading gate stock...
                  </p>
                ) : poolQuery.isError ? (
                  <p className="text-sm text-error">
                    Could not load gate stock. Go back and try again.
                  </p>
                ) : products.length === 0 ? (
                  <div className="flex min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-8 text-center">
                    <PackageIcon className="mb-2 h-6 w-6 text-text-muted" />
                    <p className="text-sm font-semibold text-text-primary">
                      Nothing to stock in
                    </p>
                    <p className="mt-1 text-xs text-text-muted">
                      No saved stock is waiting at this gate.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="relative w-64">
                        <SearchIcon className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-text-muted" />
                        <Input
                          aria-label="Filter products at gate"
                          size="sm"
                          placeholder="Search stock code or description..."
                          value={productSearch}
                          onChange={(e) => setProductSearch(e.target.value)}
                          className="pl-8"
                        />
                      </div>
                    </div>
                  <TableContainer className="border border-border shadow-none">
                    <Thead>
                      <Tr>
                        <Th className="w-10 text-center">
                          <input
                            type="checkbox"
                            aria-label="Select all products"
                            checked={
                              products.length > 0 &&
                              products.every((p) =>
                                selectedCodes.has(p.stock_code),
                              )
                            }
                            onChange={(e) =>
                              setSelectedCodes(
                                e.target.checked
                                  ? new Set(products.map((p) => p.stock_code))
                                  : new Set(),
                              )
                            }
                          />
                        </Th>
                        <Th>Product</Th>
                        <Th>At Gate</Th>
                        <Th>Customer &amp; Stock</Th>
                        <Th>Stock in</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {products
                        .filter((p) => {
                          const q = productSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            p.stock_code.toLowerCase().includes(q) ||
                            (p.description ?? "").toLowerCase().includes(q)
                          );
                        })
                        .map((p) => (
                        <Tr key={p.stock_code}>
                          <Td className="text-center">
                            <input
                              type="checkbox"
                              aria-label={`Select ${p.stock_code}`}
                              checked={selectedCodes.has(p.stock_code)}
                              onChange={(e) =>
                                setSelectedCodes((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(p.stock_code);
                                  else next.delete(p.stock_code);
                                  return next;
                                })
                              }
                            />
                          </Td>
                          <Td>
                            <ProductCell
                              stockCode={p.stock_code}
                              description={p.description}
                            />
                          </Td>
                          <Td>
                            <ChipsWithTotal
                              breakdown={serializeColorPairs(
                                p.left_pairs,
                                p.unit_conversions?.set,
                              )}
                              unit="set"
                              conversions={p.unit_conversions}
                            />
                          </Td>
                          <Td>
                            {(() => {
                              const customers = p.customer_breakdown ?? [];
                              const companyPairs =
                                p.company_pairs ??
                                (customers.length === 0
                                  ? Object.values(p.left_pairs).reduce(
                                      (s, v) => s + v,
                                      0,
                                    )
                                  : 0);
                              const companyColors =
                                p.company_colors ??
                                (customers.length === 0 ? p.left_pairs : {});
                              return (
                                <div className="space-y-1.5 text-xs">
                                  {customers.length > 0 && (
                                    <div className="space-y-1">
                                      {customers.map((c) => (
                                        <div
                                          key={c.customer_name}
                                          className="flex flex-wrap items-center gap-2"
                                        >
                                          <span className="min-w-[4.5rem] shrink-0 font-medium text-brand">
                                            {c.customer_name}
                                          </span>
                                          <ChipsWithTotal
                                            breakdown={serializeColorPairs(
                                              c.colors,
                                              p.unit_conversions?.set,
                                            )}
                                            unit="set"
                                            conversions={p.unit_conversions}
                                          />
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                  {companyPairs > 0 && (
                                    <div
                                      className={
                                        customers.length > 0
                                          ? "flex flex-wrap items-center gap-2 border-t border-border/60 pt-1.5"
                                          : "flex flex-wrap items-center gap-2"
                                      }
                                    >
                                      <span className="min-w-[4.5rem] shrink-0 font-medium text-text-muted">
                                        Stock
                                      </span>
                                      <ChipsWithTotal
                                        breakdown={serializeColorPairs(
                                          companyColors,
                                          p.unit_conversions?.set,
                                        )}
                                        unit="set"
                                        conversions={p.unit_conversions}
                                      />
                                    </div>
                                  )}
                                  {customers.length === 0 &&
                                    companyPairs <= 0 && (
                                      <span className="text-text-muted">—</span>
                                    )}
                                </div>
                              );
                            })()}
                          </Td>
                          <PopupCell
                            label={`Stock in colors for ${p.stock_code}`}
                            display={
                              draft[p.stock_code] ? (
                                <ChipsWithTotal
                                  breakdown={draft[p.stock_code]}
                                  unit="set"
                                  conversions={p.unit_conversions}
                                />
                              ) : (
                                <span className="text-text-muted">
                                  Choose colors
                                </span>
                              )
                            }
                          >
                            <PresetColorPicker
                              value={draft[p.stock_code] ?? ""}
                              onChange={(value) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  [p.stock_code]: value,
                                }))
                              }
                              unit="set"
                              allowed={p.left_pairs}
                              conversions={p.unit_conversions}
                              remaining={p.left_pairs}
                              remainingLabel="At gate:"
                            />
                          </PopupCell>
                        </Tr>
                      ))}
                    </Tbody>
                  </TableContainer>
                  </div>
                )}
                {error && (
                  <p role="alert" className="text-xs font-medium text-error">
                    {error}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
