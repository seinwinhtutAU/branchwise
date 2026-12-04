import React from "react";
import {
  EDITABLE_COLUMN_HINT,
  EditMark,
} from "@renderer/components/features/wholesale/shared/ui";
import { Button } from "@renderer/components/ui/Button";
import { PlusIcon, TrashIcon } from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { CellInput } from "@renderer/components/features/wholesale/shared/ui";
import {
  emptyCost,
  type Receiving,
  type ReceivingCost,
} from "@renderer/components/features/wholesale/receiving/receivings";
import { formatKyat } from "@renderer/components/features/wholesale/shared/shared";
import { splitBaht } from "../shared/baht";
import { InBaht } from "../shared/InBaht";
import { CELL, CELL_TD, CELL_TD_WRAP, CELL_WRAP } from "./cellStyles";
import { MoneyCells } from "./MoneyCells";
import { RateColumnHeader } from "../shared/RateColumnHeader";
import { isForeignCurrency, previewKyatAmount } from "../shared/currency";
import { ReceiptThumbnail } from "../shared/ReceiptThumbnail";
import { getActiveSession } from "../masterData/masterData";
import {
  deleteCostImage,
  setWholesaleCostCoverImage,
  uploadCostImage,
} from "../masterData/masterDataApi";
import { queryClient } from "@renderer/lib/queryClient";
import { invalidateWholesale } from "../shared/queryKeys";

/** Transportation costs of one receiving, one row per charge. */
export function ReceivingCostsTable({
  receiving,
  defaultStage = "",
  defaultDate = "",
  costs,
  todayRate,
  onChange,
  dirty = false,
  saving = false,
  hideSummary = false,
  onSave,
}: {
  receiving?: Receiving;
  defaultStage?: string;
  defaultDate?: string;
  costs: ReceivingCost[];
  /** Today's Baht rate, offered when a Baht amount is first typed. */
  todayRate: number;
  onChange: (costs: ReceivingCost[]) => void;
  dirty?: boolean;
  saving?: boolean;
  hideSummary?: boolean;
  onSave?: () => void;
}): React.JSX.Element {
  const [defaultRate, setDefaultRate] = React.useState(todayRate);
  React.useEffect(() => setDefaultRate(todayRate), [todayRate]);
  function setCost(index: number, patch: Partial<ReceivingCost>): void {
    onChange(
      costs.map((cost, position) =>
        position === index ? { ...cost, ...patch } : cost,
      ),
    );
  }

  function addCost(): void {
    const seed = receiving?.receiving_id ?? "voucher";
    const stage = receiving?.gate ?? defaultStage ?? "";
    const dateStr = receiving?.received_on ?? defaultDate ?? "";
    onChange([...costs, emptyCost(seed, stage, dateStr)]);
  }
  const thbCostCount = costs.filter(
    (cost) =>
      isForeignCurrency(cost.currency_code ?? "") &&
      (cost.original_amount ?? 0) > 0,
  ).length;
  function applyRateToAll(rate: number): void {
    setDefaultRate(rate);
    onChange(
      costs.map((cost) => {
        const original = cost.original_amount ?? 0;
        if (!isForeignCurrency(cost.currency_code ?? "") || original <= 0)
          return cost;
        return {
          ...cost,
          exchange_rate: rate,
          amount: previewKyatAmount(original, rate),
        };
      }),
    );
  }

  const total = costs.reduce((sum, cost) => sum + (cost.amount || 0), 0);
  const bahtCosts = splitBaht(costs);
  const bahtNote =
    bahtCosts.kyatOnly > 0
      ? `${formatKyat(bahtCosts.kyatOnly)} was paid in MMK only and is not counted here.`
      : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg-base">
      <div
        className={
          hideSummary
            ? "flex flex-wrap items-center justify-end gap-3 border-b border-border bg-bg-subtle/20 px-4 py-2 sm:px-5"
            : "flex flex-wrap items-center justify-between gap-3 border-b border-border bg-bg-subtle/20 px-4 py-2 sm:px-5"
        }
      >
        {!hideSummary && (
          <p className="flex flex-wrap items-center gap-y-1 text-[13px] text-text-muted">
            <span>
              Total transport cost:{" "}
              <b className="font-mono text-brand">{formatKyat(total)}</b>
              <InBaht
                amount={bahtCosts.baht > 0 ? bahtCosts.baht : null}
                note={bahtNote}
              />
            </span>
          </p>
        )}
        <div className="flex items-center gap-2">
          {onSave && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onSave}
              loading={saving}
              disabled={!dirty || saving}
              className="h-7 px-2.5 text-[13px]"
            >
              Save transport costs
            </Button>
          )}
          <Button
            size="sm"
            onClick={addCost}
            className="h-7 gap-1 px-2.5 text-[13px]"
          >
            <PlusIcon className="h-3 w-3" />
            Add cost
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-3 pt-3 sm:px-4">
        {costs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-text-muted">
            No transport costs yet. Press Add cost.
          </div>
        ) : (
          <TableContainer className="rounded-none border-x border-b border-border shadow-none">
            <Thead>
              <Tr>
                <Th className="w-10 !py-1 text-center">#</Th>
                <Th
                  className="w-12 !py-1 text-center"
                  title="Attached slip / receipt"
                >
                  Slip
                </Th>
                <Th className="w-40 !py-1" title={EDITABLE_COLUMN_HINT}>
                  Date <EditMark />
                </Th>
                <Th
                  className="w-32 !py-1 text-right"
                  title={EDITABLE_COLUMN_HINT}
                >
                  Amount (THB) <EditMark />
                </Th>
                <RateColumnHeader
                  defaultRate={defaultRate}
                  affectedRows={thbCostCount}
                  onApply={applyRateToAll}
                />
                <Th
                  className="w-36 !py-1 text-right"
                  title={EDITABLE_COLUMN_HINT}
                >
                  Amount (MMK) <EditMark />
                </Th>
                <Th className="min-w-[12rem] !py-1" title={EDITABLE_COLUMN_HINT}>
                  Note <EditMark />
                </Th>
                <Th className="w-10 !py-1" aria-label="Actions" />
              </Tr>
            </Thead>
          <Tbody>
            {costs.map((cost, index) => {
              return (
                <Tr key={cost.cost_id}>
                  <Td className="!py-0 text-center font-mono text-[13px] text-text-muted">
                    {index + 1}
                  </Td>
                  <Td className="!py-0 text-center align-middle">
                    <ReceiptThumbnail
                      imageUrl={cost.image_url}
                      imageUrls={cost.image_urls}
                      label={
                        cost.stage || cost.carrier || "Transport cost"
                      }
                      date={cost.cost_date}
                      note={cost.note}
                      amount={formatKyat(cost.amount || 0)}
                      onImageChange={(nextUrl) =>
                        setCost(index, { image_url: nextUrl })
                      }
                      onImagesChange={(nextUrls) =>
                        setCost(index, {
                          image_url: nextUrls[0] ?? null,
                          image_urls: nextUrls,
                        })
                      }
                      onUploadFile={
                        cost.cost_id && !cost.cost_id.startsWith("rc-new-")
                          ? async (file) => {
                              const session = getActiveSession();
                              if (!session) throw new Error("Not signed in.");
                              const res = await uploadCostImage(
                                session,
                                cost.cost_id,
                                file,
                              );
                              setCost(index, {
                                image_url: res.image_url,
                                image_urls: res.image_urls,
                              });
                              await invalidateWholesale(queryClient);
                              return res.image_urls[res.image_urls.length - 1];
                            }
                          : undefined
                      }
                      onDeleteImage={
                        cost.cost_id && !cost.cost_id.startsWith("rc-new-")
                          ? async (imageUrl) => {
                              const session = getActiveSession();
                              if (!session) throw new Error("Not signed in.");
                              const res = await deleteCostImage(
                                session,
                                cost.cost_id,
                                imageUrl,
                              );
                              setCost(index, {
                                image_url: res.image_url,
                                image_urls: res.image_urls,
                              });
                              await invalidateWholesale(queryClient);
                            }
                          : undefined
                      }
                      onSetCoverImage={
                        cost.cost_id && !cost.cost_id.startsWith("rc-new-")
                          ? async (imageUrl) => {
                              const session = getActiveSession();
                              if (!session) throw new Error("Not signed in.");
                              await setWholesaleCostCoverImage(
                                session,
                                cost.cost_id,
                                imageUrl,
                              );
                              await invalidateWholesale(queryClient);
                            }
                          : undefined
                      }
                    />
                  </Td>
                  <Td className={CELL_TD}>
                    <CellInput
                      label={`Transport cost date ${index + 1}`}
                      placeholder="YYYY-MM-DD"
                      type="date"
                      value={cost.cost_date}
                      onChange={(cost_date) => setCost(index, { cost_date })}
                      className={CELL}
                    />
                  </Td>
                  <MoneyCells
                    label={`Transport cost ${index + 1}`}
                    value={cost}
                    todayRate={defaultRate}
                    onChange={(patch) => setCost(index, patch)}
                  />
                  <Td className={CELL_TD_WRAP}>
                    <CellInput
                      label={`Transport cost note ${index + 1}`}
                      placeholder="Note"
                      value={cost.note}
                      multiline
                      onChange={(next) => setCost(index, { note: next })}
                      className={CELL_WRAP}
                    />
                  </Td>
                  <Td className="!p-0 text-center align-middle">
                    <button
                      type="button"
                      onClick={() =>
                        onChange(costs.filter((_, at) => at !== index))
                      }
                      className="rounded p-1.5 text-text-muted transition-colors hover:bg-error-subtle hover:text-error"
                      title="Remove transport cost"
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </Td>
                </Tr>
              );
            })}
            <Tr className="bg-bg-subtle font-semibold">
              <Td className="!py-1 text-[13px]" colSpan={3}>
                Total transport cost
              </Td>
              <Td className="!py-1 text-right font-mono text-[13px] text-brand whitespace-nowrap">
                {bahtCosts.baht > 0 ? (
                  <InBaht amount={bahtCosts.baht} note={bahtNote} />
                ) : null}
              </Td>
              <Td className="!py-1 text-center font-mono text-[13px] text-text-muted">
                —
              </Td>
              <Td className="!py-1 text-right font-mono text-[13px] text-brand whitespace-nowrap">
                {formatKyat(total)}
              </Td>
              <Td className="!py-1" />
              <Td className="!py-1" />
            </Tr>
          </Tbody>
        </TableContainer>
        )}
      </div>
    </div>
  );
}
