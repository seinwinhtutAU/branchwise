import React from "react";
import { CellInput, EDITABLE_COLUMN_HINT, EditMark } from "./ui";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { PlusIcon, TrashIcon, WarningIcon } from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { formatKyat, todayIso } from "./shared";
import { InBaht } from "./InBaht";
import {
  CELL,
  CELL_TD,
  CELL_TD_WRAP,
  CELL_WRAP,
} from "../receiving/cellStyles";
import { MoneyCells, type MoneyFields } from "../receiving/MoneyCells";
import { RateColumnHeader } from "./RateColumnHeader";
import { type Payment } from "../orders/customerOrders";
import { isForeignCurrency, previewKyatAmount } from "./currency";
import { ReceiptThumbnail } from "./ReceiptThumbnail";
import { getActiveSession } from "../masterData/masterData";
import {
  deletePaymentImage,
  setWholesalePaymentCoverImage,
  uploadPaymentImage,
} from "../masterData/masterDataApi";
import { queryClient } from "@renderer/lib/queryClient";
import { invalidateWholesale } from "./queryKeys";

/** A payment added with "Add payment" that is not saved yet. */
export type NewPayment = MoneyFields & {
  draft_id: string;
  paid_on: string;
  note: string;
  image_url?: string | null;
  image_urls?: string[];
};

/** A saved payment the person has typed over. */
export type PaymentEdit = MoneyFields & {
  paid_on: string;
  note: string;
  image_url?: string | null;
  image_urls?: string[];
};

/** The same three figures in Baht, for what is owed to a supplier who is paid in Baht. */
export interface BahtFigures {
  total: number;
  paid: number;
  balance: number;
  /** Paid in Kyat only: not counted in the Baht paid. */
  paidKyatOnly?: number;
}

export interface PaymentsTabProps {
  /** When given, the totals also show in Baht beside the Kyat. */
  baht?: BahtFigures;
  total: number;
  paid: number;
  balance: number;
  /** "Paid" for what we pay a supplier, "Received" for what a customer pays us. */
  paidLabel: string;
  /** "Left to pay" or "Left to collect". */
  balanceLabel: string;
  todayRate: number;
  savedPayments: Payment[];
  newPayments: NewPayment[];
  setNewPayments: React.Dispatch<React.SetStateAction<NewPayment[]>>;
  paymentEdits: Record<string, PaymentEdit>;
  setPaymentEdits: React.Dispatch<
    React.SetStateAction<Record<string, PaymentEdit>>
  >;
  /** Rows to flash when they have just appeared. */
  flashPaymentIds?: ReadonlySet<string>;
  /** Take a row out of the table at once when it is being deleted, instead of fading it. */
  hidePendingRows?: boolean;
  /** Let the note cell grow over several lines. */
  multilineNote?: boolean;
  /** Hide the top Total/Paid/Balance strip when a parent summary strip is shown. */
  hideSummary?: boolean;
  isPending: (paymentId: string) => boolean;
  onDeletePayment: (paymentId: string, amount: number) => void;
}

export function PaymentsTab({
  baht,
  total,
  paid,
  balance,
  paidLabel,
  balanceLabel,
  todayRate,
  savedPayments,
  newPayments,
  setNewPayments,
  paymentEdits,
  setPaymentEdits,
  flashPaymentIds,
  hidePendingRows = false,
  multilineNote = false,
  hideSummary = false,
  isPending,
  onDeletePayment,
}: PaymentsTabProps): React.JSX.Element {
  const [defaultRate, setDefaultRate] = React.useState(todayRate);
  React.useEffect(() => setDefaultRate(todayRate), [todayRate]);
  // Anything entered in Baht is also written in brackets after the Kyat figure.
  // Each figure only when there is Baht behind it: a total in Baht, what was paid in Baht, and what is
  // left only when the total is in Baht too.
  const totalBaht = baht && baht.total > 0 ? baht.total : null;
  const paidBaht = baht && baht.paid > 0 ? baht.paid : null;
  const isOverpaid = Math.round(balance) < 0;
  const isUnderpaid = Math.round(balance) > 0;
  const balanceBaht =
    baht && baht.total > 0 && isUnderpaid ? baht.balance : null;
  const paidNote =
    (baht?.paidKyatOnly ?? 0) > 0
      ? `${formatKyat(baht?.paidKyatOnly ?? 0)} was paid in MMK only and is not counted here.`
      : undefined;
  const paymentRows = [
    ...savedPayments.map((payment) => ({
      ...payment,
      ...(paymentEdits[payment.payment_id] ?? {}),
    })),
    ...newPayments,
  ];
  const thbPaymentCount = paymentRows.filter(
    (payment) =>
      isForeignCurrency(payment.currency_code ?? "") &&
      (payment.original_amount ?? 0) > 0,
  ).length;

  function applyRateToAll(rate: number): void {
    setDefaultRate(rate);
    setPaymentEdits((current) => {
      const next = { ...current };
      for (const payment of savedPayments) {
        const row = { ...payment, ...(current[payment.payment_id] ?? {}) };
        const original = row.original_amount ?? 0;
        if (!isForeignCurrency(row.currency_code ?? "") || original <= 0)
          continue;
        next[payment.payment_id] = {
          paid_on: row.paid_on,
          amount: previewKyatAmount(original, rate),
          currency_code: row.currency_code,
          original_amount: original,
          exchange_rate: rate,
          image_url: row.image_url,
          image_urls: row.image_urls ?? (row.image_url ? [row.image_url] : []),
          note: row.note ?? "",
        };
      }
      return next;
    });
    setNewPayments((current) =>
      current.map((payment) => {
        const original = payment.original_amount ?? 0;
        if (!isForeignCurrency(payment.currency_code ?? "") || original <= 0)
          return payment;
        return {
          ...payment,
          amount: previewKyatAmount(original, rate),
          exchange_rate: rate,
        };
      }),
    );
  }
  return (
    <>
      <div
        className={cn(
          "flex flex-wrap items-center gap-3 border-b border-border bg-bg-subtle/20 px-4 py-2 sm:px-5",
          hideSummary ? "justify-end" : "justify-between",
        )}
      >
        {!hideSummary && (
          <p className="flex flex-wrap items-center gap-y-1 text-[13px] text-text-muted">
            <span className="pr-4">
              Total:{" "}
              <b className="font-mono text-text-primary">{formatKyat(total)}</b>
              <InBaht amount={totalBaht} />
            </span>
            <span className="border-l border-border px-4">
              {paidLabel}:{" "}
              <b className="font-mono text-brand">{formatKyat(paid)}</b>
              <InBaht amount={paidBaht} note={paidNote} />
            </span>
            <span className="border-l border-border pl-4">
              {balanceLabel}:{" "}
              <b
                className={cn(
                  "font-mono",
                  isUnderpaid
                    ? "text-error"
                    : isOverpaid
                      ? "text-error"
                      : "text-success",
                )}
              >
                {isOverpaid
                  ? `${formatKyat(Math.abs(balance))} over total`
                  : formatKyat(balance)}
              </b>
              <InBaht amount={balanceBaht} />
            </span>
          </p>
        )}
        <Button
          size="sm"
          onClick={() =>
            setNewPayments((current) => [
              ...current,
              {
                draft_id: `new-${Date.now()}-${current.length}`,
                paid_on: todayIso(),
                amount: 0,
                currency_code: "MMK",
                original_amount: null,
                exchange_rate: null,
                note: "",
              },
            ])
          }
          className="h-7 gap-1 px-2.5 text-[13px]"
        >
          <PlusIcon className="h-3 w-3" />
          Add payment
        </Button>
      </div>

      {isOverpaid && (
        <div className="flex items-center gap-2 border-b border-error/30 bg-error/10 px-4 py-2 text-xs font-medium text-error sm:px-5">
          <WarningIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>
            Total payments ({formatKyat(paid)}) exceed the total amount (
            {formatKyat(total)}) by {formatKyat(Math.abs(balance))}. Please
            adjust payment amounts before saving.
          </span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto px-3 pt-3 sm:px-4">
        {savedPayments.length === 0 && newPayments.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-text-muted">
            No payments yet. Press Add payment.
          </div>
        ) : (
          <TableContainer className="rounded-none border-x border-b border-border shadow-none">
            <Thead>
              <Tr>
                <Th className="w-10 !py-1 text-center">#</Th>
                <Th
                  className="w-12 !py-1 text-center"
                  title="Attached receipt photo"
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
                  affectedRows={thbPaymentCount}
                  onApply={applyRateToAll}
                />
                <Th
                  className="w-36 !py-1 text-right"
                  title={EDITABLE_COLUMN_HINT}
                >
                  Amount (MMK) <EditMark />
                </Th>
                <Th
                  className="min-w-[12rem] !py-1"
                  title={EDITABLE_COLUMN_HINT}
                >
                  Note <EditMark />
                </Th>
                <Th className="w-10 !py-1" aria-label="Actions" />
              </Tr>
            </Thead>
            <Tbody>
              {savedPayments.map((p, index) => {
                const leaving = isPending(p.payment_id);
                if (leaving && hidePendingRows) return null;
                const row = { ...p, ...(paymentEdits[p.payment_id] ?? {}) };
                const edit = (
                  change: Partial<
                    MoneyFields & {
                      paid_on: string;
                      note: string;
                      image_url?: string | null;
                      image_urls?: string[];
                    }
                  >,
                ): void =>
                  setPaymentEdits((current) => ({
                    ...current,
                    [p.payment_id]: {
                      paid_on: row.paid_on,
                      amount: row.amount,
                      currency_code: row.currency_code,
                      original_amount: row.original_amount,
                      exchange_rate: row.exchange_rate,
                      image_url: row.image_url,
                      image_urls:
                        row.image_urls ??
                        (row.image_url ? [row.image_url] : []),
                      note: row.note ?? "",
                      ...change,
                    },
                  }));
                return (
                  <Tr
                    key={p.payment_id}
                    className={cn(
                      flashPaymentIds?.has(p.payment_id) && "animate-row-flash",
                      leaving && "animate-row-leave",
                    )}
                  >
                    <Td className="!py-1 text-center font-mono text-[13px] text-text-muted">
                      {index + 1}
                    </Td>
                    <Td className="!py-0 text-center align-middle">
                      <ReceiptThumbnail
                        imageUrl={row.image_url}
                        imageUrls={row.image_urls}
                        label={paidLabel ? `${paidLabel} slip` : "Payment slip"}
                        date={row.paid_on}
                        note={row.note}
                        amount={formatKyat(row.amount || 0)}
                        onImageChange={(nextUrl) =>
                          edit({ image_url: nextUrl })
                        }
                        onImagesChange={(nextUrls) =>
                          edit({
                            image_url: nextUrls[0] ?? null,
                            image_urls: nextUrls,
                          })
                        }
                        onUploadFile={
                          p.payment_id && !p.payment_id.startsWith("new-")
                            ? async (file) => {
                                const session = getActiveSession();
                                if (!session) throw new Error("Not signed in.");
                                const res = await uploadPaymentImage(
                                  session,
                                  p.payment_id,
                                  file,
                                );
                                edit({
                                  image_url: res.image_url,
                                  image_urls: res.image_urls,
                                });
                                await invalidateWholesale(queryClient, ["orders", "vouchers", "finance"]);
                                return res.image_urls[
                                  res.image_urls.length - 1
                                ];
                              }
                            : undefined
                        }
                        onDeleteImage={
                          p.payment_id && !p.payment_id.startsWith("new-")
                            ? async (imageUrl) => {
                                const session = getActiveSession();
                                if (!session) throw new Error("Not signed in.");
                                const res = await deletePaymentImage(
                                  session,
                                  p.payment_id,
                                  imageUrl,
                                );
                                edit({
                                  image_url: res.image_url,
                                  image_urls: res.image_urls,
                                });
                                await invalidateWholesale(queryClient, ["orders", "vouchers", "finance"]);
                              }
                            : undefined
                        }
                        onSetCoverImage={
                          p.payment_id && !p.payment_id.startsWith("new-")
                            ? async (imageUrl) => {
                                const session = getActiveSession();
                                if (!session) throw new Error("Not signed in.");
                                await setWholesalePaymentCoverImage(
                                  session,
                                  p.payment_id,
                                  imageUrl,
                                );
                                await invalidateWholesale(queryClient, ["orders", "vouchers", "finance"]);
                              }
                            : undefined
                        }
                      />
                    </Td>
                    <Td className={CELL_TD}>
                      <CellInput
                        label={`Date of payment ${index + 1}`}
                        placeholder="YYYY-MM-DD"
                        type="date"
                        value={row.paid_on}
                        onChange={(paid_on) => edit({ paid_on })}
                        className={CELL}
                      />
                    </Td>
                    <MoneyCells
                      label={`Payment ${index + 1}`}
                      value={row}
                      todayRate={defaultRate}
                      onChange={(change) => edit(change)}
                    />
                    <Td className={multilineNote ? CELL_TD_WRAP : CELL_TD}>
                      <CellInput
                        label={`Note on payment ${index + 1}`}
                        placeholder="Note"
                        multiline={multilineNote}
                        value={row.note ?? ""}
                        onChange={(note) => edit({ note })}
                        className={multilineNote ? CELL_WRAP : CELL}
                      />
                    </Td>
                    <Td className="!p-0 text-center align-middle">
                      <button
                        type="button"
                        onClick={() => onDeletePayment(p.payment_id, p.amount)}
                        className="rounded p-1.5 text-text-muted transition-colors hover:bg-error-subtle hover:text-error"
                        title="Remove payment"
                      >
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    </Td>
                  </Tr>
                );
              })}
              {newPayments.map((row, offset) => {
                const index = savedPayments.length + offset;
                const patch = (
                  change: Partial<(typeof newPayments)[number]>,
                ): void =>
                  setNewPayments((current) =>
                    current.map((entry) =>
                      entry.draft_id === row.draft_id
                        ? { ...entry, ...change }
                        : entry,
                    ),
                  );
                return (
                  <Tr key={row.draft_id}>
                    <Td className="!py-1 text-center font-mono text-[13px] text-text-muted">
                      {index + 1}
                    </Td>
                    <Td className="!py-0 text-center align-middle">
                      <ReceiptThumbnail
                        imageUrl={row.image_url}
                        imageUrls={row.image_urls}
                        label={paidLabel ? `${paidLabel} slip` : "Payment slip"}
                        date={row.paid_on}
                        note={row.note}
                        amount={formatKyat(row.amount || 0)}
                        onImageChange={(nextUrl) =>
                          patch({ image_url: nextUrl })
                        }
                        onImagesChange={(nextUrls) =>
                          patch({
                            image_url: nextUrls[0] ?? null,
                            image_urls: nextUrls,
                          })
                        }
                      />
                    </Td>
                    <Td className={CELL_TD}>
                      <CellInput
                        label={`Date of payment ${index + 1}`}
                        placeholder="YYYY-MM-DD"
                        type="date"
                        value={row.paid_on}
                        onChange={(paid_on) => patch({ paid_on })}
                        className={CELL}
                      />
                    </Td>
                    <MoneyCells
                      label={`Payment ${index + 1}`}
                      value={row}
                      todayRate={defaultRate}
                      onChange={(change) => patch(change)}
                    />
                    <Td className={multilineNote ? CELL_TD_WRAP : CELL_TD}>
                      <CellInput
                        label={`Note on payment ${index + 1}`}
                        placeholder="Note"
                        multiline={multilineNote}
                        value={row.note}
                        onChange={(note) => patch({ note })}
                        className={multilineNote ? CELL_WRAP : CELL}
                      />
                    </Td>
                    <Td className="!p-0 text-center align-middle">
                      <button
                        type="button"
                        onClick={() =>
                          setNewPayments((current) =>
                            current.filter(
                              (entry) => entry.draft_id !== row.draft_id,
                            ),
                          )
                        }
                        className="rounded p-1.5 text-text-muted transition-colors hover:bg-error-subtle hover:text-error"
                        title="Remove payment"
                      >
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    </Td>
                  </Tr>
                );
              })}
              <Tr className="bg-bg-subtle font-semibold">
                <Td className="!py-1 text-[13px]" colSpan={3}>
                  Total paid
                </Td>
                <Td className="!py-1 text-right font-mono text-[13px] text-brand whitespace-nowrap">
                  {paidBaht ? <InBaht amount={paidBaht} note={paidNote} /> : null}
                </Td>
                <Td className="!py-1 text-center font-mono text-[13px] text-text-muted">
                  —
                </Td>
                <Td className="!py-1 text-right font-mono text-[13px] text-brand whitespace-nowrap">
                  {formatKyat(paid)}
                </Td>
                <Td className="!py-1" />
                <Td className="!py-1" />
              </Tr>
            </Tbody>
          </TableContainer>
        )}
      </div>
    </>
  );
}
