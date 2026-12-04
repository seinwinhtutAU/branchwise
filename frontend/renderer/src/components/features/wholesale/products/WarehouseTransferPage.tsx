import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import {
  ChevronLeftIcon,
  PackageIcon,
  SearchIcon,
} from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { ChipsWithTotal } from "../shared/ChipsWithTotal";
import { HistoryTabs } from "../shared/directory/HistoryTabs";
import { PlaceInput } from "../shared/PlaceInput";
import { ProductCell } from "../shared/ProductCell";
import { WHOLESALE_QUERY_KEYS, invalidateWholesale } from "../shared/queryKeys";
import { colorQtyProblem, parseColorQty, todayIso } from "../shared/shared";
import { formatSets, PAIRS_PER, toPairs, type UnitConversions } from "../shared/units";
import { serializeColorPairs, type StockRecord } from "../inventory/stock";
import { WHOLESALE_STOCK_URL } from "../inventory/inventoryApi";
import { useHydrateMasterData, useRecentPlaceRoles } from "../masterData/masterData";
import { PresetColorPicker } from "../orders/PresetColorPicker";
import { PopupCell } from "../receiving/PopupCell";
import { ReceivingWarehouseHistoryTable } from "../receiving/ReceivingWarehouseHistoryTable";
import {
  ALL_TRANSFERS_URL,
  createStockTransfer,
  type StockTransfer,
} from "../vouchers/stockTransfersApi";

/**
 * Full-page Warehouse-to-Warehouse transfer view, matching GateStockInPage ("Stock in warehouse").
 * Uses POST /api/wholesale/stock-transfers with source_kind="warehouse".
 */
export function WarehouseTransferPage({
  session,
  initialFromWarehouse = "",
  onBack,
}: {
  session: Session;
  initialFromWarehouse?: string;
  onBack: () => void;
}): React.JSX.Element {
  const showToast = useToast();
  const queryClient = useQueryClient();
  useHydrateMasterData(session);
  const recentPlaces = useRecentPlaceRoles(session);

  const [fromWarehousePick, setFromWarehousePick] = useState<string | null>(
    initialFromWarehouse ? initialFromWarehouse : null,
  );
  const [toWarehouse, setToWarehouse] = useState("");
  const [moveDate, setMoveDate] = useState(() => todayIso());
  const [note, setNote] = useState("");
  const [autoConfirm, setAutoConfirm] = useState(true);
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

  const stockQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.stock, "transfer-page"],
    queryFn: () =>
      fetchJson<StockRecord[]>(
        `${WHOLESALE_STOCK_URL}?page_size=2000`,
        session,
      ),
    staleTime: 0,
  });

  const transfersQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.transfers, "warehouse-history"],
    queryFn: () => fetchJson<StockTransfer[]>(ALL_TRANSFERS_URL, session),
    staleTime: 0,
  });

  const warehousesWithStock = useMemo(() => {
    const names = new Set<string>();
    for (const rec of stockQuery.data ?? []) {
      for (const loc of rec.locations ?? []) {
        if (
          loc.is_warehouse !== false &&
          (loc.warehouse_pairs ?? loc.on_hand_pairs) > 0
        ) {
          names.add(loc.location);
        }
      }
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [stockQuery.data]);

  const effectiveFrom =
    fromWarehousePick ??
    warehousesWithStock[0] ??
    recentPlaces.warehouses[0] ??
    "";

  const products = useMemo(() => {
    if (!effectiveFrom) return [];
    const fromCf = effectiveFrom.toLowerCase();
    const rows: Array<{
      stock_code: string;
      description: string;
      unit_conversions: UnitConversions;
      left_pairs: Record<string, number>;
      availableText: string;
    }> = [];

    for (const rec of stockQuery.data ?? []) {
      const loc = (rec.locations ?? []).find(
        (l) =>
          l.is_warehouse !== false &&
          l.location.trim().toLowerCase() === fromCf,
      );
      if (!loc) continue;
      const whPairs = loc.warehouse_pairs ?? loc.on_hand_pairs ?? 0;
      if (whPairs <= 0) continue;
      const rawColors = (loc.warehouse_colors ?? loc.colors ?? "").trim();
      const conversions = PAIRS_PER;
      const parsed: Record<string, number> = {};
      for (const entry of parseColorQty(rawColors)) {
        const c = entry.color.trim().toLowerCase();
        parsed[c] =
          (parsed[c] ?? 0) +
          toPairs(entry.qty, entry.unit ?? "set", conversions);
      }
      if (Object.values(parsed).reduce((s, v) => s + v, 0) <= 0) continue;
      rows.push({
        stock_code: rec.stock_code,
        description: rec.description,
        unit_conversions: conversions,
        left_pairs: parsed,
        availableText: serializeColorPairs(parsed, conversions.set),
      });
    }
    return rows.sort((a, b) => a.stock_code.localeCompare(b.stock_code));
  }, [stockQuery.data, effectiveFrom]);

  const warehouseHistory = useMemo(() => {
    const all = transfersQuery.data ?? [];
    const fromCf = effectiveFrom.toLowerCase();
    return all.filter(
      (t) =>
        (t.source_kind ?? "warehouse") === "warehouse" &&
        (!fromCf || t.from_location.trim().toLowerCase() === fromCf),
    );
  }, [transfersQuery.data, effectiveFrom]);

  async function submit(): Promise<void> {
    const src = effectiveFrom.trim();
    const dst = toWarehouse.trim();
    if (!src) {
      setError("Choose a source warehouse.");
      return;
    }
    if (!dst) {
      setError("Choose a destination warehouse.");
      return;
    }
    if (src.toLowerCase() === dst.toLowerCase()) {
      setError("Destination warehouse must be different from source warehouse.");
      return;
    }
    if (!moveDate) {
      setError("Choose a transfer date.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const refreshed = await stockQuery.refetch();
      if (refreshed.isError || !refreshed.data) {
        throw new Error("Could not refresh warehouse stock. Please try again.");
      }

      const lines: {
        stock_code: string;
        color_breakdown: string;
        unit: "set";
      }[] = [];

      for (const [code, breakdown] of Object.entries(draft)) {
        if (!breakdown.trim()) continue;
        const problem = colorQtyProblem(breakdown);
        if (problem) throw new Error(`${code}: ${problem}`);
        const product = products.find((p) => p.stock_code === code);
        if (!product) {
          throw new Error(`${code} is no longer available at ${src}.`);
        }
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
          if (!Number.isSafeInteger(pairs) || pairs <= 0) {
            throw new Error(`Enter a positive quantity for ${code} ${color}.`);
          }
          const avail = product.left_pairs[color] ?? 0;
          if (pairs > avail) {
            throw new Error(
              `${code} ${color} now has only ${formatSets(avail, product.unit_conversions)} available at ${src}.`,
            );
          }
        }
        if (Object.keys(selected).length > 0) {
          lines.push({
            stock_code: code,
            color_breakdown: serializeColorPairs(
              selected,
              product.unit_conversions.set,
            ),
            unit: "set",
          });
        }
      }

      if (!lines.length) {
        setError("Choose at least one product and color to transfer.");
        return;
      }

      await createStockTransfer(session, {
        source_kind: "warehouse",
        from_location: src,
        to_location: dst,
        moved_on: moveDate,
        note: note.trim(),
        auto_confirm: autoConfirm,
        lines,
      });

      await invalidateWholesale(queryClient);
      showToast("success", `Stock moved from ${src} to ${dst}.`);
      onBack();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not transfer stock.",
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
            aria-label="Back to products"
            disabled={saving}
            onClick={onBack}
          >
            <ChevronLeftIcon className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-lg font-bold">Warehouse transfer</h1>
            <p className="text-xs text-text-muted">
              Move available stock from one warehouse to another
            </p>
          </div>
        </div>
        {activeTab === "products" && (
          <Button
            size="sm"
            loading={saving}
            disabled={saving}
            onClick={() => void submit()}
          >
            Transfer stock
          </Button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-6">
        <div className="space-y-4">
          {error && (
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full sm:w-52">
              <PlaceInput
                role="warehouse"
                label="From warehouse"
                prioritize={recentPlaces.warehouses}
                value={effectiveFrom}
                disabled={saving}
                onChange={(val) => {
                  setFromWarehousePick(val);
                  setDraft({});
                  setSelectedCodes(new Set());
                  setHistoryPage(1);
                  setError(null);
                }}
                placeholder="Choose warehouse"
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
                    label="To warehouse"
                    prioritize={recentPlaces.warehouses}
                    exclude={effectiveFrom ? [effectiveFrom] : undefined}
                    value={toWarehouse}
                    disabled={saving}
                    onChange={setToWarehouse}
                    placeholder="Destination warehouse"
                  />
                </div>
                <div className="w-full sm:w-44">
                  <Input
                    label="Transfer date"
                    type="date"
                    value={moveDate}
                    disabled={saving}
                    onChange={(e) => setMoveDate(e.target.value)}
                  />
                </div>
                <div className="w-full sm:w-52">
                  <Input
                    label="Note (optional)"
                    value={note}
                    disabled={saving}
                    placeholder="Reason or carrier..."
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
                <label className="flex h-10 cursor-pointer items-center gap-2 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={autoConfirm}
                    disabled={saving}
                    onChange={(e) => setAutoConfirm(e.target.checked)}
                  />
                  <span>Confirm arrival immediately</span>
                </label>
              </>
            )}
          </div>

          <HistoryTabs
            ariaLabel="Warehouse transfer tabs"
            idPrefix="warehouse-transfer"
            panelId="warehouse-transfer-panel"
            tabs={[
              { id: "products", label: "To transfer", count: products.length },
              {
                id: "history",
                label: "Transfer History",
                count: warehouseHistory.length,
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
                            product.unit_conversions.set,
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
            id="warehouse-transfer-panel"
            role="tabpanel"
            aria-labelledby={`warehouse-transfer-${activeTab}`}
            className="space-y-4"
          >
            {activeTab === "history" ? (
              !effectiveFrom ? (
                <p className="text-sm text-text-muted">
                  Choose a warehouse to see transfer history.
                </p>
              ) : transfersQuery.isError ? (
                <p role="alert" className="text-sm text-error">
                  Could not load transfer history.
                </p>
              ) : (
                <ReceivingWarehouseHistoryTable
                  session={session}
                  gate={effectiveFrom}
                  transfers={warehouseHistory}
                  loading={transfersQuery.isLoading}
                  page={historyPage}
                  onPageChange={setHistoryPage}
                  onDeleted={() => void transfersQuery.refetch()}
                  embedded
                />
              )
            ) : !effectiveFrom ? (
              <div className="flex min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-8 text-center">
                <PackageIcon className="mb-2 h-6 w-6 text-text-muted" />
                <p className="text-sm font-semibold text-text-primary">
                  Choose a warehouse
                </p>
                <p className="mt-1 text-xs text-text-muted">
                  Select a source warehouse above to see goods available to transfer.
                </p>
              </div>
            ) : stockQuery.isLoading ? (
              <p className="text-sm text-text-muted">
                Loading warehouse stock...
              </p>
            ) : stockQuery.isError ? (
              <p className="text-sm text-error">
                Could not load warehouse stock. Go back and try again.
              </p>
            ) : products.length === 0 ? (
              <div className="flex min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-8 text-center">
                <PackageIcon className="mb-2 h-6 w-6 text-text-muted" />
                <p className="text-sm font-semibold text-text-primary">
                  Nothing to transfer
                </p>
                <p className="mt-1 text-xs text-text-muted">
                  No stock is available at {effectiveFrom}.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="relative w-64">
                    <SearchIcon className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-text-muted" />
                    <Input
                      aria-label="Filter products to transfer"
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
                    <Th>At {effectiveFrom}</Th>
                    <Th>Transfer</Th>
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
                          breakdown={p.availableText}
                          unit="set"
                          conversions={p.unit_conversions}
                        />
                      </Td>
                      <PopupCell
                        label={`Transfer colors for ${p.stock_code}`}
                        display={
                          draft[p.stock_code] ? (
                            <ChipsWithTotal
                              breakdown={draft[p.stock_code]}
                              unit="set"
                              conversions={p.unit_conversions}
                            />
                          ) : (
                            <span className="text-text-muted">
                              Click to choose colors
                            </span>
                          )
                        }
                      >
                        {() => (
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
                            remainingLabel="At warehouse:"
                          />
                        )}
                      </PopupCell>
                    </Tr>
                  ))}
                </Tbody>
              </TableContainer>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
