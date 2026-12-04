import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { Select } from "@renderer/components/ui/Select";
import { formatSets } from "../shared/units";
import { Modal } from "@renderer/components/ui/Modal";
import { SuggestInput } from "../shared/formFields";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesaleReceivings,
} from "../shared/queryKeys";
import {
  SUPPLIER_VOUCHERS_URL,
  vouchersFromWire,
  type SupplierVoucherWire,
} from "../vouchers/supplierVouchersApi";
import { parseColorQty } from "../shared/shared";
import {
  PAIRS_PER,
  toPairs,
  type Unit,
  type UnitConversions,
} from "../shared/units";
import { PresetColorPicker } from "../orders/PresetColorPicker";
import { canonicalStockCode } from "../masterData/masterData";
import { RECEIVINGS_URL, correctReceivingAllocation } from "./receivingsApi";

export function colorPairs(
  breakdown: string,
  unit: Unit,
  conversions: UnitConversions = PAIRS_PER,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const entry of parseColorQty(breakdown)) {
    const color = entry.color.trim().toLowerCase();
    if (color)
      result[color] =
        (result[color] ?? 0) +
        toPairs(entry.qty, entry.unit ?? unit, conversions);
  }
  return result;
}

export interface CorrectionTarget {
  itemId: string;
  allocationId: string | null;
  currentVoucherId?: string;
  stockCode: string;
  label: string;
  colors: Record<string, number>;
  unitConversions?: UnitConversions;
  alternatives?: CorrectionTarget[];
}

export function AllocationCorrectionModal({
  session,
  target: initialTarget,
  onClose,
}: {
  session: Session;
  target: CorrectionTarget;
  onClose: () => void;
}): React.JSX.Element {
  const alternatives = initialTarget.alternatives ?? [initialTarget];
  const [sourceIndex, setSourceIndex] = useState(0);
  const target = alternatives[sourceIndex] ?? initialTarget;
  const [voucherSearch, setVoucherSearch] = useState("");
  const [voucherId, setVoucherId] = useState("");
  const [reason, setReason] = useState("");
  const [breakdown, setBreakdown] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const queryClient = useQueryClient();
  const vouchers = useQuery({
    queryKey: WHOLESALE_QUERY_KEYS.vouchers,
    queryFn: ({ signal }) =>
      fetchJson<SupplierVoucherWire[]>(
        `${SUPPLIER_VOUCHERS_URL}?page_size=2000`,
        session,
        signal,
      ),
    select: vouchersFromWire,
  });
  const eligibleVouchers = useQuery({
    queryKey: [
      ...WHOLESALE_QUERY_KEYS.receivings,
      "eligible-vouchers",
      target.itemId,
    ],
    queryFn: () =>
      fetchJson<{ voucher_ids: string[] }>(
        `${RECEIVINGS_URL}/items/${encodeURIComponent(target.itemId)}/eligible-vouchers`,
        session,
      ),
  });
  const candidates = useMemo(() => {
    const eligibleIds = new Set(eligibleVouchers.data?.voucher_ids ?? []);
    const targetCode = canonicalStockCode(target.stockCode).trim().toLowerCase();
    const withMatch = (vouchers.data ?? [])
      .filter(
        (v) =>
          v.voucher_id !== target.currentVoucherId &&
          eligibleIds.has(v.voucher_id),
      )
      .map((voucher) => ({
        voucher,
        hasProduct: voucher.lines.some(
          (l) =>
            canonicalStockCode(l.stock_code).trim().toLowerCase() ===
            targetCode,
        ),
      }));
    return [
      ...withMatch.filter((entry) => entry.hasProduct),
      ...withMatch.filter((entry) => !entry.hasProduct),
    ];
  }, [vouchers.data, eligibleVouchers.data, target.currentVoucherId, target.stockCode]);

  const amounts = colorPairs(
    breakdown,
    "set",
    target.unitConversions ?? PAIRS_PER,
  );

  const valid =
    Object.keys(amounts).length > 0 &&
    Object.entries(amounts).every(
      ([c, n]) => Number.isInteger(n) && n > 0 && n <= target.colors[c],
    );
  async function save(): Promise<void> {
    setSaving(true);
    try {
      await correctReceivingAllocation(
        session,
        target.itemId,
        target.allocationId,
        voucherId,
        amounts,
        reason.trim(),
      );
      await invalidateWholesaleReceivings(queryClient);
      toast("success", "Allocation corrected.");
      onClose();
    } catch (error) {
      toast(
        "error",
        error instanceof Error
          ? error.message
          : "Could not correct allocation.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      title="Correct allocation"
      size="lg"
      subtitle="Move received goods to the correct voucher."
      busy={saving}
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={
              !voucherId ||
              !reason.trim() ||
              !valid ||
              eligibleVouchers.isLoading ||
              eligibleVouchers.isError ||
              !(eligibleVouchers.data?.voucher_ids ?? []).includes(voucherId)
            }
            onClick={() => void save()}
          >
            Save correction
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <section
          aria-labelledby="correction-source-heading"
          className="space-y-3"
        >
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-subtle text-xs font-bold text-brand"
            >
              1
            </span>
            <h3
              id="correction-source-heading"
              className="text-sm font-semibold text-text-primary"
            >
              Source &amp; destination
            </h3>
          </div>
          <div className="rounded-lg border border-border bg-bg-subtle/40 px-3 py-2.5">
            <div className="select-text font-mono text-sm font-semibold text-text-primary">
              {target.stockCode}
            </div>
            <div className="mt-1 text-xs text-text-secondary">
              {target.label}
            </div>
          </div>
          {alternatives.length > 1 && (
            <Select
              label="Allocation to adjust"
              value={String(sourceIndex)}
              disabled={saving}
              onChange={(event) => {
                setSourceIndex(Number(event.target.value));
                setBreakdown("");
                setVoucherId("");
                setVoucherSearch("");
              }}
            >
              {alternatives.map((entry, index) => (
                <option
                  key={`${entry.allocationId}-${entry.itemId}`}
                  value={index}
                >
                  {entry.label} ·{" "}
                  {Object.entries(entry.colors)
                    .map(
                      ([color, pairs]) =>
                        `${color} · ${formatSets(pairs, entry.unitConversions)}`,
                    )
                    .join(", ")}{" "}
                  (allocation {index + 1})
                </option>
              ))}
            </Select>
          )}
          <SuggestInput
            label="Move to voucher"
            placeholder="Select or search voucher number / supplier..."
            value={voucherSearch}
            showChevron
            onChange={(value) => {
              setVoucherSearch(value);
              setVoucherId("");
            }}
            disabled={
              saving || eligibleVouchers.isLoading || eligibleVouchers.isError
            }
            footer={
              vouchers.isLoading ? (
                <div className="px-3 py-2 text-xs text-text-muted">
                  Loading vouchers...
                </div>
              ) : !candidates.length ? (
                <div className="px-3 py-2 text-xs text-text-muted">
                  No other vouchers at the same gate.
                </div>
              ) : undefined
            }
            suggestions={candidates.map(({ voucher: v, hasProduct }) => ({
              value: `${v.voucher_no} · ${v.supplier_name}`,
              badge: hasProduct ? "Has product" : "Same gate",
              searchText: `${v.voucher_no} ${v.supplier_name}`,
              onSelect: () => {
                setVoucherSearch(`${v.voucher_no} · ${v.supplier_name}`);
                setVoucherId(v.voucher_id);
              },
            }))}
          />
          {eligibleVouchers.isError && (
            <p className="text-xs text-error">
              Could not verify vouchers for this gate.
            </p>
          )}
          {vouchers.isError && (
            <p className="text-xs text-error">Could not load vouchers.</p>
          )}
          {!vouchers.isLoading &&
            !eligibleVouchers.isLoading &&
            !eligibleVouchers.isError &&
            !voucherId &&
            !candidates.length && (
              <p className="text-xs text-text-muted">
                No other vouchers at the same gate.
              </p>
            )}
        </section>
        <section
          aria-labelledby="correction-colors-heading"
          className="space-y-3 border-t border-border pt-5"
        >
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-subtle text-xs font-bold text-brand"
            >
              2
            </span>
            <h3
              id="correction-colors-heading"
              className="text-sm font-semibold text-text-primary"
            >
              Colors &amp; quantities
            </h3>
          </div>
          <PresetColorPicker
            key={sourceIndex}
            value={breakdown}
            onChange={setBreakdown}
            unit="set"
            conversions={target.unitConversions}
            allowed={target.colors}
            remaining={target.colors}
            remainingLabel="Available to move:"
            disabled={saving}
          />
        </section>
        <section
          aria-labelledby="correction-reason-heading"
          className="space-y-3 border-t border-border pt-5"
        >
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-subtle text-xs font-bold text-brand"
            >
              3
            </span>
            <h3
              id="correction-reason-heading"
              className="text-sm font-semibold text-text-primary"
            >
              Reason for correction
            </h3>
          </div>
          <Input
            label="Reason"
            value={reason}
            maxLength={500}
            disabled={saving}
            placeholder="e.g. Supplier confirmed the correct voucher"
            onChange={(e) => setReason(e.target.value)}
          />
        </section>
      </div>
    </Modal>
  );
}
