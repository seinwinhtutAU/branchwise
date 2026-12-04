import { cleanDecimal } from "@renderer/lib/decimalText";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { Modal } from "@renderer/components/ui/Modal";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { Select } from "@renderer/components/ui/Select";
import {
  formatKyat,
  todayIso,
} from "@renderer/components/features/wholesale/shared/shared";
import {
  DEFAULT_CURRENCY,
  FOREIGN_CURRENCIES,
  isForeignCurrency,
  previewKyatAmount,
  type CurrencyCode,
} from "@renderer/components/features/wholesale/shared/currency";
import {
  invalidateWholesaleCustomers,
  invalidateWholesaleVouchers,
} from "@renderer/components/features/wholesale/shared/queryKeys";
import { ReceiptThumbnail } from "@renderer/components/features/wholesale/shared/ReceiptThumbnail";
import { uploadPaymentImage } from "@renderer/components/features/wholesale/masterData/masterDataApi";
import {
  recordCustomerPayment,
  updateCustomerPayment,
} from "@renderer/components/features/wholesale/vouchers/supplierVouchersApi";
import { type CustomerPayment } from "./CustomerPaymentsList";

interface StagedSlip {
  file: File;
  url: string;
}

export function CustomerPaymentDialog({
  open,
  onClose,
  session,
  customerId,
  customerName,
  balanceDue,
  todayRate,
  initialPayment = null,
}: {
  open: boolean;
  onClose: () => void;
  session: Session;
  customerId?: string | null;
  customerName: string;
  balanceDue: number;
  todayRate: number;
  initialPayment?: CustomerPayment | null;
}): React.JSX.Element {
  const showToast = useToast();
  const queryClient = useQueryClient();
  const isEditing = Boolean(initialPayment?.paymentId);

  const [paidOn, setPaidOn] = useState(todayIso());
  const [currency, setCurrency] = useState<CurrencyCode>(DEFAULT_CURRENCY);
  const [amount, setAmount] = useState("");
  const [rate, setRate] = useState(todayRate ? String(todayRate) : "");
  const [note, setNote] = useState("");
  const [existingSlips, setExistingSlips] = useState<string[]>([]);
  const [slipItems, setSlipItems] = useState<StagedSlip[]>([]);
  const [saving, setSaving] = useState(false);
  const slipItemsRef = useRef<StagedSlip[]>([]);
  slipItemsRef.current = slipItems;

  const initializedPayment = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      initializedPayment.current = null;
      return;
    }
    const formKey = initialPayment?.paymentId ?? "new";
    if (initializedPayment.current === formKey) return;
    initializedPayment.current = formKey;
    if (initialPayment) {
      const initCurr = (
        initialPayment.currencyCode === "THB" ? "THB" : DEFAULT_CURRENCY
      ) as CurrencyCode;
      const initForeign = isForeignCurrency(initCurr);
      setPaidOn(initialPayment.paidOn || todayIso());
      setCurrency(initCurr);
      setAmount(
        initForeign && initialPayment.originalAmount != null
          ? String(initialPayment.originalAmount)
          : String(initialPayment.amount),
      );
      setRate(
        initialPayment.exchangeRate && initialPayment.exchangeRate > 0
          ? String(initialPayment.exchangeRate)
          : todayRate
            ? String(todayRate)
            : "",
      );
      setNote(initialPayment.note || "");
      const urls =
        initialPayment.imageUrls && initialPayment.imageUrls.length > 0
          ? initialPayment.imageUrls
          : initialPayment.imageUrl
            ? [initialPayment.imageUrl]
            : [];
      setExistingSlips(urls);
    } else {
      setPaidOn(todayIso());
      setCurrency(DEFAULT_CURRENCY);
      setAmount("");
      setRate(todayRate ? String(todayRate) : "");
      setNote("");
      setExistingSlips([]);
    }
    setSlipItems((prev) => {
      prev.forEach((item) => URL.revokeObjectURL(item.url));
      return [];
    });
  }, [open, todayRate, initialPayment]);

  useEffect(() => {
    return () => {
      slipItemsRef.current.forEach((item) => URL.revokeObjectURL(item.url));
    };
  }, []);

  const foreign = isForeignCurrency(currency);
  const parsedAmount = Number(amount) || 0;
  const parsedRate = Number(rate) || 0;
  const kyatPreview = foreign
    ? previewKyatAmount(parsedAmount, parsedRate)
    : parsedAmount;

  const effectiveBalanceDue = balanceDue + (initialPayment?.amount ?? 0);

  function handleFillBalance(): void {
    if (effectiveBalanceDue <= 0) return;
    if (foreign) {
      if (parsedRate <= 0) return;
      const thb = Math.round((effectiveBalanceDue / parsedRate) * 100) / 100;
      setAmount(String(thb));
      return;
    }
    setAmount(String(Math.round(effectiveBalanceDue)));
  }

  async function handleSubmit(): Promise<void> {
    if (kyatPreview <= 0 || (foreign && parsedRate <= 0)) return;
    setSaving(true);
    try {
      const saved =
        isEditing && initialPayment
          ? await updateCustomerPayment(session, initialPayment.paymentId, {
              paid_on: paidOn,
              currency_code: currency,
              amount: kyatPreview,
              ...(foreign
                ? { original_amount: parsedAmount, exchange_rate: parsedRate }
                : {}),
              image_url: existingSlips[0] ?? null,
              image_urls: existingSlips,
              note: note.trim(),
            })
          : await recordCustomerPayment(session, {
              customer_id: customerId,
              customer_name: customerName,
              paid_on: paidOn,
              currency_code: currency,
              amount: kyatPreview,
              ...(foreign
                ? { original_amount: parsedAmount, exchange_rate: parsedRate }
                : {}),
              note: note.trim(),
            });

      let slipWarning: string | null = null;
      if (slipItems.length > 0 && saved.payment_id) {
        try {
          for (const item of slipItems) {
            await uploadPaymentImage(session, saved.payment_id, item.file);
          }
        } catch (uploadErr) {
          slipWarning =
            uploadErr instanceof Error
              ? uploadErr.message
              : "Could not upload slip image.";
        }
      }

      await Promise.all([
        invalidateWholesaleVouchers(queryClient),
        invalidateWholesaleCustomers(queryClient),
        queryClient.invalidateQueries({
          queryKey: ["wholesale", "customer-payments"],
        }),
      ]);

      if (slipWarning) {
        showToast(
          "error",
          `Saved ${formatKyat(kyatPreview)} from ${customerName}, but slip upload failed: ${slipWarning}`,
        );
      } else {
        showToast(
          "success",
          isEditing
            ? `Updated payment to ${formatKyat(kyatPreview)} for ${customerName}.`
            : `Recorded ${formatKyat(kyatPreview)} from ${customerName}.`,
        );
      }
      onClose();
    } catch (err) {
      showToast(
        "error",
        err instanceof Error
          ? err.message
          : isEditing
            ? "Could not update payment."
            : "Could not record payment.",
      );
    } finally {
      setSaving(false);
    }
  }


  const remainingAfter = effectiveBalanceDue - kyatPreview;
  const canSubmit =
    !saving && kyatPreview > 0 && (!foreign || parsedRate > 0);
  const disabledHint =
    kyatPreview <= 0
      ? "Enter an amount to record payment."
      : foreign && parsedRate <= 0
        ? "Enter a valid exchange rate."
        : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        isEditing
          ? `Edit payment · ${customerName}`
          : `Collect payment · ${customerName}`
      }
      size="md"
      actions={
        <div className="flex w-full items-center justify-between gap-3">
          <span className="text-xs text-text-muted">
            {disabledHint ?? ""}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="customer-payment-form"
              variant="primary"
              loading={saving}
              disabled={!canSubmit}
            >
              {isEditing ? "Save changes" : "Record payment"}
            </Button>
          </div>
        </div>
      }
    >
      <form
        id="customer-payment-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) void handleSubmit();
        }}
        className="space-y-4"
      >
        {/* Section 1: Balance & Amount */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-text-muted">
                {effectiveBalanceDue > 0 ? "Left to collect" : "Account status"}
              </span>
              <span
                className={
                  effectiveBalanceDue > 0
                    ? "font-mono font-semibold text-error tabular-nums"
                    : "font-mono font-semibold text-success tabular-nums"
                }
              >
                {effectiveBalanceDue < 0
                  ? `Credit ${formatKyat(Math.abs(effectiveBalanceDue))}`
                  : effectiveBalanceDue === 0
                    ? "Paid"
                    : formatKyat(effectiveBalanceDue)}
              </span>
            </div>
            {effectiveBalanceDue > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={foreign && parsedRate <= 0}
                title={
                  foreign && parsedRate <= 0
                    ? "Enter exchange rate first"
                    : undefined
                }
                onClick={handleFillBalance}
                className="h-7 px-2.5 text-xs text-brand"
              >
                Fill full balance
              </Button>
            )}
          </div>

          <div
            className={
              foreign
                ? "grid gap-3 sm:grid-cols-3"
                : "grid gap-3 sm:grid-cols-2"
            }
          >
            <Select
              label="Currency"
              size="sm"
              value={currency}
              onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
            >
              <option value={DEFAULT_CURRENCY}>{DEFAULT_CURRENCY}</option>
              {FOREIGN_CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
            {foreign && (
              <Input
                label="Exchange rate"
                size="sm"
                inputMode="decimal"
                value={rate}
                placeholder="Rate"
                onChange={(e) => setRate(e.target.value)}
              />
            )}
            <Input
              label={`Amount (${currency})`}
              size="sm"
              autoFocus
              inputMode="decimal"
              value={amount}
              placeholder="0"
              onChange={(e) => setAmount(cleanDecimal(e.target.value))}
            />
          </div>

          {(foreign || kyatPreview > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
              <div className="font-mono">
                {foreign ? (
                  <>
                    Equivalent:{" "}
                    <span className="font-semibold text-text-primary">
                      {formatKyat(kyatPreview)}
                    </span>
                    {parsedRate > 0 && (
                      <span className="ml-1.5">
                        (1 {currency} = {parsedRate.toLocaleString("en-US")} MMK)
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    Recording:{" "}
                    <span className="font-semibold text-text-primary">
                      {formatKyat(kyatPreview)}
                    </span>
                  </>
                )}
              </div>
              {kyatPreview > 0 && effectiveBalanceDue > 0 && (
                <div className="font-mono tabular-nums">
                  After payment:{" "}
                  <span
                    className={
                      remainingAfter <= 0
                        ? "font-semibold text-success"
                        : "font-semibold text-text-primary"
                    }
                  >
                    {remainingAfter < 0
                      ? `Credit ${formatKyat(Math.abs(remainingAfter))}`
                      : formatKyat(remainingAfter)}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Section 2: Date & Note */}
        <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
          <Input
            label="Payment date"
            type="date"
            size="sm"
            value={paidOn}
            onChange={(e) => setPaidOn(e.target.value)}
          />
          <Input
            label="Note (optional)"
            size="sm"
            value={note}
            placeholder="Transfer / cash / deposit"
            onChange={(e) => setNote(e.target.value)}
          />
        </div>

        {/* Section 3: Receipt slip */}
        <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-text-muted">
              Receipt slip (optional)
            </div>
            <div className="mt-0.5 text-xs text-text-muted">
              {existingSlips.length + slipItems.length === 0
                ? "Attach a bank transfer slip or receipt photo"
                : `${existingSlips.length + slipItems.length} ${existingSlips.length + slipItems.length === 1 ? "slip" : "slips"} attached`}
            </div>
          </div>
          <ReceiptThumbnail
            imageUrls={[
              ...existingSlips,
              ...slipItems.map((item) => item.url),
            ]}
            label={`${customerName} payment slip`}
            date={paidOn}
            note={note}
            amount={kyatPreview > 0 ? formatKyat(kyatPreview) : undefined}
            size="md"
            onUploadFile={async (file) => {
              const url = URL.createObjectURL(file);
              setSlipItems((prev) => [...prev, { file, url }]);
              return url;
            }}
            onDeleteImage={async (url) => {
              if (!url) return;
              if (existingSlips.includes(url)) {
                setExistingSlips((prev) => prev.filter((u) => u !== url));
                return;
              }
              setSlipItems((prev) =>
                prev.filter((item) => {
                  if (item.url === url) {
                    URL.revokeObjectURL(item.url);
                    return false;
                  }
                  return true;
                }),
              );
            }}
          />
        </div>
      </form>
    </Modal>
  );
}
