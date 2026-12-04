import { useExplainScreen } from "@renderer/components/features/explain/explainContext";
import { useEffect, useMemo, useRef, useState } from "react";
import { NamedInput } from "../shared/NamedInput";
import { PlaceInput } from "../shared/PlaceInput";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { useAppSettings } from "@renderer/lib/appSettings";
import { fetchJson } from "@renderer/lib/queryClient";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { Field } from "@renderer/components/ui/Field";
import { Input } from "@renderer/components/ui/Input";
import { WorkPage } from "@renderer/components/features/wholesale/shared/WorkPage";
import { useDraft } from "@renderer/components/features/wholesale/shared/useDraft";
import { PlusIcon } from "@renderer/components/ui/icons";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesaleVouchers,
} from "@renderer/components/features/wholesale/shared/queryKeys";
import {
  addToList,
  productOf,
  canonicalStockCode,
  useNameList,
} from "@renderer/components/features/wholesale/masterData/masterData";
import {
  Panel,
  StepBar,
} from "@renderer/components/features/wholesale/shared/ui";
import {
  DEFAULT_CURRENCY,
  isForeignCurrency,
} from "@renderer/components/features/wholesale/shared/currency";
import {
  PAIRS_PER,
  pricedAmount,
  type Unit,
} from "@renderer/components/features/wholesale/shared/units";
import {
  colorQtyProblem,
  formatKyat,
  todayIso,
} from "@renderer/components/features/wholesale/shared/shared";
import { EMPTY_LINE, sets, type DraftLine } from "./types";
import {
  mergeColorQty,
  draftPairs,
  draftToVoucherLine,
  voucherLineToDraft,
} from "./voucherOrderUtils";
import { VoucherLinesTable } from "./VoucherLinesTable";
import { VoucherPhotosButton } from "./VoucherPhotosButton";
import { ProductPhotoViewerModal } from "../shared/ProductPhotoViewerModal";
import {
  SUPPLIER_VOUCHERS_URL,
  createSupplierVoucher,
  uploadVoucherPhoto,
  type NewSupplierVoucherInput,
} from "./supplierVouchersApi";
import {
  discountAmount,
  type DiscountKind,
} from "./supplierVouchers";
import { newStop } from "../delivery/shipments";
import { createShipment } from "../delivery/shipmentsApi";

const draftKey = (userId: string): string =>
  `wholesale.newPurchase.v1:${userId}`;

export interface NewPurchasePrefill {
  supplier?: string;
  customer?: string;
  stockCode?: string;
  quantity?: number;
  lines?: unknown[];
}

interface PurchaseDraft {
  step: number;
  supplier: string;
  defaultCustomer?: string;
  date: string;
  cargo: string;
  packages: string;
  lines: DraftLine[];
  gate: string;
  note?: string;
  discountKind?: DiscountKind;
  discountValue?: string;
  discountRate?: string;
}

function makeLine(raw: unknown): DraftLine {
  const line =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const code = typeof line.stock_code === "string" ? line.stock_code : "";
  const product = productOf(code);
  const unit = (
    line.unit === "pair" || line.unit === "dozen" ? line.unit : "set"
  ) as Unit;
  const colors =
    typeof line.color_breakdown === "string" ? line.color_breakdown : "";
  const qty = typeof line.quantity === "number" ? line.quantity : 0;
  const colorBreakdown =
    colors ||
    (qty > 0
      ? `standard${qty}${unit === "pair" ? "p" : unit === "dozen" ? "d" : "s"}`
      : "");
  const orderLineId =
    typeof line.order_line_id === "string" ? line.order_line_id : "";
  const remaining = typeof line.remaining === "number" ? line.remaining : 0;
  // Several order lines at once (from "What to buy"), or one from a single order line.
  const manyLinks = Array.isArray(line.for_order_lines)
    ? (line.for_order_lines as {
        order_line_id: string;
        quantity_pairs: number;
      }[])
    : undefined;
  const rawDisplayCode =
    typeof line.display_stock_code === "string" && line.display_stock_code.trim()
      ? line.display_stock_code.trim().toUpperCase()
      : "";
  return {
    ...EMPTY_LINE,
    for_order_lines:
      manyLinks && manyLinks.length > 0
        ? manyLinks
        : orderLineId && remaining > 0
          ? [{ order_line_id: orderLineId, quantity_pairs: remaining }]
          : undefined,
    stock_code: product?.stock_code ?? code,
    display_stock_code:
      rawDisplayCode || code.trim().toUpperCase() || (product?.stock_code ?? code),
    description:
      typeof line.description === "string"
        ? line.description
        : (product?.description ?? ""),
    product_group:
      line.product_group === "lady" ||
      line.product_group === "child" ||
      line.product_group === "other"
        ? line.product_group
        : (product?.product_group ?? "man"),
    inventory_groups:
      Array.isArray(line.inventory_groups) && line.inventory_groups.length
        ? (line.inventory_groups as string[])
        : product?.product_groups?.length
          ? product.product_groups
          : product && product.product_group !== "other"
            ? [product.product_group]
            : [],
    color_breakdown: colorBreakdown,
    unit,
    unit_conversions: product?.default_unit_conversions ?? PAIRS_PER,
    buying_price:
      typeof line.buying_price === "number"
        ? String(line.buying_price)
        : typeof line.buying_price === "string"
          ? line.buying_price
          : product?.default_buying_price
            ? String(product.default_buying_price)
            : "",
  };
}

// eslint-disable-next-line react-refresh/only-export-components
export function initialDraft(prefill?: NewPurchasePrefill): PurchaseDraft {
  const imported: DraftLine[] = [];
  for (const raw of prefill?.lines ?? []) {
    const line = makeLine(raw);
    const duplicate = imported.findIndex(
      (item) => item.stock_code.toLowerCase() === line.stock_code.toLowerCase(),
    );
    if (duplicate >= 0)
      imported[duplicate] = {
        ...imported[duplicate],
        color_breakdown: mergeColorQty(
          imported[duplicate].color_breakdown,
          line.color_breakdown,
        ),
        for_order_lines: [
          ...(imported[duplicate].for_order_lines ?? []),
          ...(line.for_order_lines ?? []),
        ],
      };
    else imported.push(line);
  }
  if (prefill?.stockCode)
    imported.push(
      makeLine({
        stock_code: prefill.stockCode,
        display_stock_code: prefill.stockCode,
        quantity: prefill.quantity ?? 0,
        unit: "pair",
      }),
    );
  return {
    step: 0,
    supplier: prefill?.supplier ?? "",
    defaultCustomer: prefill?.customer ?? "",
    date: todayIso(),
    cargo: "",
    packages: "",
    lines: imported.length
      ? imported
      : [{ ...EMPTY_LINE, customer_name: prefill?.customer ?? "" }],
    gate: "",
    note: "",
    discountKind: "none",
    discountValue: "",
    discountRate: "",
  };
}

export function NewPurchasePage({
  session,
  onBack,
  prefill,
  onUnsavedChange,
}: {
  session: Session;
  onBack: () => void;
  prefill?: NewPurchasePrefill;
  onUnsavedChange?: (dirty: boolean) => void;
}): React.JSX.Element {
  // Takes part in explain mode; the form for a new supplier voucher.
  useExplainScreen({
    tab: "newPurchase",
    branchId: null,
    dateFrom: null,
    dateTo: null,
  });
  const toast = useToast();
  const queryClient = useQueryClient();
  const { settings } = useAppSettings(session);
  const todayRate = Number(settings?.today_exchange_rates?.THB) || 0;
  const [draft, setDraft, clearDraft] = useDraft<PurchaseDraft>(
    draftKey(session.wholesaleBranchId ? `${session.user.id}:${session.wholesaleBranchId}` : session.user.id),
    initialDraft(prefill),
  );
  // When explicitly opening with prefilled content (from "What to buy" or a specific product/supplier),
  // the prefill must take precedence over any stale half-finished draft.
  const hasPrefillLines = Boolean(prefill?.lines && prefill.lines.length > 0);
  const hasPrefillStock = Boolean(prefill?.stockCode);
  const hasDifferentSupplier = Boolean(
    prefill?.supplier && draft.supplier && prefill.supplier !== draft.supplier,
  );
  const shouldUsePrefill =
    hasPrefillLines || hasPrefillStock || hasDifferentSupplier;

  const base = shouldUsePrefill ? initialDraft(prefill) : draft;

  const [step, setStep] = useState(base.step);
  // Opened with prefill (e.g. from What to buy or a supplier's own page): prefill wins over stale draft.
  const [supplier, setSupplier] = useState(
    shouldUsePrefill
      ? base.supplier
      : (prefill?.supplier || draft.supplier),
  );
  const [defaultCustomer] = useState(
    prefill?.customer || base.defaultCustomer || "",
  );
  const [date, setDate] = useState(base.date);
  const [cargo, setCargo] = useState(base.cargo ?? "");
  const [packages, setPackages] = useState(base.packages ?? "");
  const [lines, setLines] = useState(base.lines);
  const [gate, setGate] = useState(base.gate);
  const [note, setNote] = useState(base.note ?? "");
  const [discountKind, setDiscountKind] = useState<DiscountKind>(
    base.discountKind ?? "none",
  );
  const [discountValue, setDiscountValue] = useState(base.discountValue ?? "");
  const [discountRate, setDiscountRate] = useState(base.discountRate ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isDirty, setIsDirty] = useState(false);
  const [addRowTick, setAddRowTick] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [photosModalOpen, setPhotosModalOpen] = useState(false);
  const [stagedPhotos, setStagedPhotos] = useState<
    { file: File; previewUrl: string }[]
  >([]);
  const stagedPhotosRef = useRef(stagedPhotos);
  stagedPhotosRef.current = stagedPhotos;
  useEffect(() => {
    return () => {
      stagedPhotosRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    };
  }, []);
  const suppliers = useNameList("suppliers");
  const dismissedSupplierRef = useRef<Set<string>>(new Set());
  const [pendingNewSupplier, setPendingNewSupplier] = useState<string | null>(
    null,
  );
  const [addingSupplier, setAddingSupplier] = useState(false);

  useEffect(() => {
    onUnsavedChange?.(isDirty || isSubmitting);
    return () => onUnsavedChange?.(false);
  }, [isDirty, isSubmitting, onUnsavedChange]);

  const nextNoQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.vouchers, "next-no"],
    queryFn: () =>
      fetchJson<{ voucher_no: string }>(
        `${SUPPLIER_VOUCHERS_URL}/next-no`,
        session,
      ),
    staleTime: 0,
  });
  const voucherNo = nextNoQuery.data?.voucher_no ?? "Loading…";
  const filledLines = useMemo(
    () => lines.filter((line) => line.stock_code.trim()),
    [lines],
  );
  const totalPairs = useMemo(
    () => filledLines.reduce((total, line) => total + draftPairs(line), 0),
    [filledLines],
  );
  const linesTotal = useMemo(
    () =>
      filledLines.reduce(
        (total, line) =>
          total +
          pricedAmount(
            draftPairs(line),
            line.unit,
            Number(line.buying_price) || 0,
            line.unit_conversions,
          ),
        0,
      ),
    [filledLines],
  );
  const discountTyped = Number(discountValue) || 0;
  const discountRateTyped = Number(discountRate) || 0;
  const discount = discountAmount(
    discountKind,
    discountTyped,
    linesTotal,
    discountRateTyped,
  );
  const totalAmount = linesTotal - discount;

  useEffect(() => {
    setDraft({
      step,
      supplier,
      defaultCustomer,
      date,
      cargo,
      packages,
      lines,
      gate,
      note,
      discountKind,
      discountValue,
      discountRate,
    });
  }, [
    cargo,
    date,
    defaultCustomer,
    discountKind,
    discountRate,
    discountValue,
    gate,
    lines,
    note,
    packages,
    setDraft,
    step,
    supplier,
  ]);

  // Cargo or a package count means the slip is already here.
  const packageCount = parseInt(packages, 10) || 0;
  const slipKnown = cargo.trim() !== "" || packageCount > 0;

  function validate(target: number): boolean {
    const next: Record<string, string> = {};
    if (target >= 1) {
      if (!date) next.date = "Choose a voucher date.";
      if (!supplier.trim()) next.supplier = "Enter a supplier name.";
      if (slipKnown && !gate.trim())
        next.gate = "Say which receiving gate the goods go to.";
    }
    if (target >= 2) {
      if (!filledLines.length) next.lines = "Add at least one product.";
      const seenLineKeys = new Set<string>();
      for (const line of filledLines) {
        const key = `${canonicalStockCode(line.stock_code).toLowerCase()}::${(line.customer_name ?? "").trim().toLowerCase()}`;
        if (seenLineKeys.has(key)) {
          next.lines = "Each stock code can only appear once per customer on a voucher.";
          break;
        }
        seenLineKeys.add(key);
      }
      filledLines.forEach((line, index) => {
        if (!line.stock_code.trim())
          next[`stock.${index}`] = "Choose a stock code.";
        else if (!line.description.trim())
          next[`stock.${index}`] = "Enter a product description.";
        if (
          !line.color_breakdown.trim() ||
          colorQtyProblem(line.color_breakdown)
        )
          next[`line.${index}`] =
            "Enter valid color quantities, such as black10s or pink2p.";
        if (
          isForeignCurrency(line.currency_code) &&
          line.original_buying_price.trim() !== "" &&
          (!Number(line.original_buying_price) || !Number(line.exchange_rate))
        )
          next[`price.${index}`] =
            "Enter the original price and exchange rate.";
      });
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }
  function lineInput(
    line: DraftLine,
    index: number,
  ): NewSupplierVoucherInput["lines"][number] {
    return {
      voucher_line_id: `draft-${index}`,
      stock_code: line.stock_code.trim(),
      display_stock_code: (line.display_stock_code || line.stock_code).trim().toUpperCase(),
      description: line.description.trim(),
      product_group: line.product_group,
      inventory_groups: line.inventory_groups?.length
        ? line.inventory_groups
        : [line.product_group],
      color_breakdown: line.color_breakdown.trim(),
      unit: line.unit,
      unit_conversions: line.unit_conversions,
      quantity_pairs: draftPairs(line),
      currency_code: line.currency_code || DEFAULT_CURRENCY,
      buying_price: Number(line.buying_price) || 0,
      // Kyat prices carry no original price or rate; the server refuses them.
      original_buying_price: isForeignCurrency(line.currency_code)
        ? Number(line.original_buying_price) || 0
        : null,
      exchange_rate: isForeignCurrency(line.currency_code)
        ? Number(line.exchange_rate) || 0
        : null,
      customer_name: (line.customer_name ?? "").trim(),
      selling_currency_code: line.selling_currency_code || DEFAULT_CURRENCY,
      selling_price: Number(line.selling_price) || 0,
      original_selling_price: isForeignCurrency(
        line.selling_currency_code || DEFAULT_CURRENCY,
      )
        ? Number(line.original_selling_price) || 0
        : null,
      selling_exchange_rate: isForeignCurrency(
        line.selling_currency_code || DEFAULT_CURRENCY,
      )
        ? Number(line.selling_exchange_rate) || 0
        : null,
      // Never link more than the voucher line ends up holding.
      for_order_lines: (() => {
        let room = draftPairs(line);
        const kept: { order_line_id: string; quantity_pairs: number }[] = [];
        for (const link of line.for_order_lines ?? []) {
          const take = Math.min(link.quantity_pairs, room);
          if (take <= 0) break;
          kept.push({
            order_line_id: link.order_line_id,
            quantity_pairs: take,
          });
          room -= take;
        }
        return kept;
      })(),
    };
  }
  async function createPurchase(): Promise<void> {
    if (!validate(2)) {
      setStep(2);
      return;
    }
    setIsSubmitting(true);
    setErrors({});
    try {
      const input: NewSupplierVoucherInput = {
        supplier_name: supplier.trim(),
        voucher_date: date,
        receiving_gate: gate.trim(),
        carrier_name: cargo.trim(),
        total_packages: packageCount,
        note: note.trim() || undefined,
        discount_kind: discountTyped > 0 ? discountKind : "none",
        discount_value: discountTyped,
        discount_exchange_rate:
          discountTyped > 0 && discountKind === "baht"
            ? discountRateTyped
            : null,
        lines: filledLines.map((line, index) => lineInput(line, index)),
      };
      const voucher = await createSupplierVoucher(session, input);
      clearDraft();
      onUnsavedChange?.(false);
      let followUpWarning = "";
      try {
        // The supplier's shipment (carrier, packages) usually comes after the voucher, so by
        // default there is none yet. One is made when it is already known.
        if (slipKnown) {
          await createShipment(session, {
            voucher_no: voucher.voucher_no,
            supplier_name: supplier.trim(),
            carrier_name: cargo.trim(),
            sent_on: date,
            total_packages: packageCount,
            total_quantity_pairs: totalPairs / 6,
            total_unit: "set",
            stops: [
              {
                ...newStop(null, gate.trim(), "", true),
                packages_received: 0,
                packages_sent: packageCount,
              },
            ],
          });
        }
        for (const item of stagedPhotos) {
          await uploadVoucherPhoto(session, voucher.voucher_id, item.file);
        }
        stagedPhotos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
        setStagedPhotos([]);
      } catch (error) {
        followUpWarning =
          error instanceof Error
            ? error.message
            : "Some follow-up items could not be saved.";
      }
      void invalidateWholesaleVouchers(queryClient).catch((error) =>
        console.warn("Purchase query refresh failed:", error),
      );
      toast(
        followUpWarning ? "error" : "success",
        followUpWarning
          ? `Voucher ${voucher.voucher_no} was created. Complete the remaining steps from its record.`
          : `Voucher ${voucher.voucher_no} created.`,
      );
      onBack();
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Could not create the voucher.";
      setErrors({ form: message });
      toast("error", message);
    } finally {
      setIsSubmitting(false);
    }
  }

  const currentStep = Math.min(2, Math.max(0, step));

  const primaryAction = (): void => {
    if (currentStep === 0) {
      if (validate(1)) setStep(1);
      return;
    }
    if (currentStep === 1) {
      if (validate(2)) setStep(2);
      return;
    }
    if (!validate(2)) return;
    const trimmed = supplier.trim();
    const isKnown = suppliers.some(
      (s) => s.toLowerCase() === trimmed.toLowerCase(),
    );
    if (
      trimmed &&
      !isKnown &&
      !dismissedSupplierRef.current.has(trimmed.toLowerCase())
    ) {
      setPendingNewSupplier(trimmed);
      return;
    }
    void createPurchase();
  };
  const handleEnter = (): void => {
    if (currentStep < 2) primaryAction();
    else primaryAction();
  };
  const result = `${isDirty ? "Draft saved" : "Draft"} · ${voucherNo} · ${sets(totalPairs)} · ${formatKyat(totalAmount)}`;

  return (
    <WorkPage
      title="New supplier voucher"
      badge={
        <span className="rounded border border-brand/20 bg-brand-subtle px-2 py-0.5 font-mono text-xs font-semibold text-brand">
          {voucherNo}
        </span>
      }
      onBack={onBack}
      onCancel={currentStep === 0 ? onBack : () => setStep(currentStep - 1)}
      cancelLabel={currentStep === 0 ? "Cancel" : "Back"}
      cancelDisabled={isSubmitting}
      primaryLabel={
        currentStep === 0
          ? "Next: Products"
          : currentStep === 1
            ? "Next: Review"
            : "Save voucher"
      }
      onPrimary={primaryAction}
      onEnter={handleEnter}
      primaryLoading={isSubmitting}
      primaryDisabled={nextNoQuery.isLoading}
      headerActions={
        isDirty ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isSubmitting}
            onClick={() => {
              clearDraft();
              onBack();
            }}
          >
            Discard draft
          </Button>
        ) : undefined
      }
      result={result}
    >
      <div className="space-y-4">
        <StepBar
          steps={["Supplier", "Products", "Review"]}
          step={currentStep}
          presentation="bar"
          onStepClick={(idx) => setStep(idx)}
        />
        <Panel className="rounded-xl border-border-strong/60 shadow-sm">
          {currentStep === 0 && (
            <section className="space-y-4 p-4 sm:p-5">
              <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                <Field
                  label="Voucher date"
                  htmlFor="purchase-date"
                  required
                  error={errors.date}
                  labelClassName="text-sm"
                >
                  <Input
                    id="purchase-date"
                    type="date"
                    value={date}
                    className="bg-bg-subtle focus:bg-bg-base"
                    onChange={(e) => {
                      setDate(e.target.value);
                      setIsDirty(true);
                    }}
                  />
                </Field>
                <NamedInput
                  list="suppliers"
                  noun="supplier"
                  label="Supplier"
                  placeholder="Choose or type a supplier"
                  value={supplier}
                  className="bg-bg-subtle focus:bg-bg-base"
                  labelClassName="text-sm"
                  required
                  error={errors.supplier}
                  onDismissed={(s) =>
                    dismissedSupplierRef.current.add(s.toLowerCase())
                  }
                  onChange={(value) => {
                    setSupplier(value);
                    setIsDirty(true);
                  }}
                />
                <PlaceInput
                  role="gate"
                  label="Receiving gate"
                  placeholder="Choose or type a gate"
                  value={gate}
                  className="bg-bg-subtle focus:bg-bg-base"
                  labelClassName="text-sm"
                  error={errors.gate}
                  onChange={(value) => {
                    setGate(value);
                    setIsDirty(true);
                  }}
                />
              </div>
              <div className="border-t border-border pt-3">
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                  <NamedInput
                    list="carriers"
                    noun="carrier"
                    label="Carrier (optional)"
                    placeholder="Choose or type a carrier"
                    value={cargo}
                    className="bg-bg-subtle focus:bg-bg-base"
                    labelClassName="text-sm"
                    onChange={(value) => {
                      setCargo(value);
                      setIsDirty(true);
                    }}
                  />
                  <Field
                    label="Packages (optional)"
                    htmlFor="purchase-packages"
                    labelClassName="text-sm"
                  >
                    <Input
                      id="purchase-packages"
                      inputMode="numeric"
                      placeholder="e.g. 12"
                      value={packages}
                      className="bg-bg-subtle focus:bg-bg-base"
                      onChange={(e) => {
                        setPackages(e.target.value.replace(/\D/g, ""));
                        setIsDirty(true);
                      }}
                    />
                  </Field>
                </div>
              </div>
            </section>
          )}

          {currentStep === 1 && (
            <section className="space-y-3 p-4 sm:p-5">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-text-primary">
                  Products
                </h3>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setAddRowTick((tick) => tick + 1)}
                    className="h-7 gap-1 px-2.5 text-[13px]"
                  >
                    <PlusIcon className="h-3 w-3" />
                    Add product
                  </Button>
                </div>
              </div>
              <div className="-mx-4 sm:-mx-5">
                <VoucherLinesTable
                  mode="new"
                  addRowTick={addRowTick}
                  defaultCustomer={defaultCustomer}
                  lines={lines.map(draftToVoucherLine)}
                  todayRate={todayRate}
                  discount={{
                    kind: discountKind,
                    value: discountTyped,
                    rate: discountRateTyped,
                  }}
                  note={note}
                  voucherPhotoCount={stagedPhotos.length}
                  voucherPhotoUrls={stagedPhotos.map((p) => p.previewUrl)}
                  onOpenPhotos={() => setPhotosModalOpen(true)}
                  onAddPhotos={(files) => {
                    const added = files.map((file) => ({
                      file,
                      previewUrl: URL.createObjectURL(file),
                    }));
                    setStagedPhotos((prev) => [...prev, ...added]);
                  }}
                  onDeletePhoto={(rawUrl) => {
                    setStagedPhotos((prev) => {
                      const target = prev.find((p) => p.previewUrl === rawUrl);
                      if (target) URL.revokeObjectURL(target.previewUrl);
                      return prev.filter((p) => p.previewUrl !== rawUrl);
                    });
                  }}
                  onNoteChange={(next) => {
                    setNote(next);
                    setIsDirty(true);
                  }}
                  onDiscountChange={(next) => {
                    setDiscountKind(next.kind);
                    setDiscountValue(
                      next.kind === "none" ? "" : String(next.value),
                    );
                    setDiscountRate(next.rate ? String(next.rate) : "");
                    setIsDirty(true);
                  }}
                  onDraftChange={(rows) => {
                    setLines((current) =>
                      rows.map((row) => voucherLineToDraft(row, current)),
                    );
                    setIsDirty(true);
                  }}
                />
              </div>
              {Object.entries(errors)
                .filter(
                  ([key]) =>
                    key === "form" ||
                    key === "lines" ||
                    key.startsWith("stock.") ||
                    key.startsWith("line.") ||
                    key.startsWith("price."),
                )
                .map(([key, message]) => (
                  <p key={key} role="alert" className="text-sm text-error">
                    {message}
                  </p>
                ))}
            </section>
          )}

          {currentStep === 2 && (
            <section className="space-y-4 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                <div className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <span className="text-xs text-text-muted">Supplier</span>
                    <p className="font-semibold text-text-primary">
                      {supplier.trim()}
                    </p>
                  </div>
                  <div>
                    <span className="text-xs text-text-muted">Date</span>
                    <p className="font-mono text-text-primary">{date}</p>
                  </div>
                  <div>
                    <span className="text-xs text-text-muted">
                      Receiving gate
                    </span>
                    <p className="text-text-primary">
                      {gate.trim() || "—"}
                    </p>
                  </div>
                  {(cargo.trim() || packages.trim()) && (
                    <div>
                      <span className="text-xs text-text-muted">
                        Carrier / Packages
                      </span>
                      <p className="text-text-primary">
                        {[
                          cargo.trim(),
                          packages.trim() ? `${packages.trim()} pkg` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setStep(0)}
                >
                  Edit supplier info
                </Button>
              </div>

              <div className="-mx-4 sm:-mx-5">
                <VoucherLinesTable
                  mode="new"
                  readOnly
                  lines={filledLines.map(draftToVoucherLine)}
                  todayRate={todayRate}
                  discount={{
                    kind: discountKind,
                    value: discountTyped,
                    rate: discountRateTyped,
                  }}
                  note={note}
                />
              </div>
              {errors.form && (
                <p role="alert" className="text-sm text-error">
                  {errors.form}
                </p>
              )}
            </section>
          )}
        </Panel>
      </div>
      {pendingNewSupplier && (
        <ConfirmDialog
          isOpen={Boolean(pendingNewSupplier)}
          title={`New supplier: “${pendingNewSupplier}”`}
          message={
            <span>
              Save{" "}
              <span className="font-semibold text-text-primary">
                “{pendingNewSupplier}”
              </span>{" "}
              to your suppliers for future vouchers?
            </span>
          }
          confirmLabel="Save supplier"
          cancelLabel="Not now"
          loading={addingSupplier}
          onConfirm={async () => {
            setAddingSupplier(true);
            try {
              const added = await addToList("suppliers", pendingNewSupplier);
              setSupplier(added);
              toast("success", `Supplier “${added}” added.`);
              setPendingNewSupplier(null);
              void createPurchase();
            } catch (err: unknown) {
              toast(
                "error",
                err instanceof Error
                  ? err.message
                  : "Could not add the supplier.",
              );
            } finally {
              setAddingSupplier(false);
            }
          }}
          onCancel={() => {
            setPendingNewSupplier(null);
            setSupplier("");
            toast(
              "info",
              "Please choose an existing supplier or save the new supplier.",
            );
          }}
        />
      )}

      <ProductPhotoViewerModal
        isOpen={photosModalOpen}
        onClose={() => setPhotosModalOpen(false)}
        stockCode="New Voucher"
        description="Voucher photos · Supplier slips & customer references"
        photos={[...stagedPhotos].reverse().map((p, i) => ({
          id: p.previewUrl,
          url: p.previewUrl,
          rawUrl: p.previewUrl,
          isCover: i === 0,
        }))}
        onAddPhotos={(files) => {
          const added = files.map((file) => ({
            file,
            previewUrl: URL.createObjectURL(file),
          }));
          setStagedPhotos((prev) => [...prev, ...added]);
        }}
        onDeletePhoto={(_idx, photo) => {
          setStagedPhotos((prev) => {
            const target = prev.find((p) => p.previewUrl === photo.rawUrl);
            if (target) URL.revokeObjectURL(target.previewUrl);
            return prev.filter((p) => p.previewUrl !== photo.rawUrl);
          });
        }}
        onSetCoverPhoto={(_idx, photo) => {
          setStagedPhotos((prev) => {
            const target = prev.find((p) => p.previewUrl === photo.rawUrl);
            if (!target) return prev;
            return [...prev.filter((p) => p.previewUrl !== photo.rawUrl), target];
          });
        }}
      />
    </WorkPage>
  );
}
