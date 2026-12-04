import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { Modal, ModalSection } from "@renderer/components/ui/Modal";
import {
  voucherSubtotal,
  type DiscountKind,
  type SupplierVoucher,
} from "@renderer/components/features/wholesale/vouchers/supplierVouchers";
import { DiscountInput } from "./DiscountInput";
import { NamedInput } from "../shared/NamedInput";
import { PlaceInput } from "../shared/PlaceInput";

/** The details known when the order is placed. Cargo and packages come with the supplier's
 *  slip and live on the shipment, not here. */
export function VoucherInfoDialog({
  open,
  voucher,
  todayRate,
  onClose,
  onSave,
}: {
  open: boolean;
  voucher: SupplierVoucher;
  /** Today's Baht rate from Settings, offered when a discount in Baht is first chosen. */
  todayRate: number;
  onClose: () => void;
  onSave: (patch: {
    supplier_name: string;
    voucher_date: string;
    receiving_gate: string;
    discount_kind: DiscountKind;
    discount_value: number;
    discount_exchange_rate: number | null;
  }) => Promise<void> | void;
}): React.JSX.Element | null {
  const [supplierName, setSupplierName] = useState(voucher.supplier_name);
  const [voucherDate, setVoucherDate] = useState(voucher.voucher_date);
  const [gate, setGate] = useState(voucher.receiving_gate ?? "");
  const [discountKind, setDiscountKind] = useState<DiscountKind>(voucher.discount_kind ?? "none");
  const [discountValue, setDiscountValue] = useState(voucher.discount_value ? String(voucher.discount_value) : "");
  const [discountRate, setDiscountRate] = useState(
    voucher.discount_exchange_rate
      ? String(voucher.discount_exchange_rate)
      : "",
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSupplierName(voucher.supplier_name);
    setVoucherDate(voucher.voucher_date);
    setGate(voucher.receiving_gate ?? "");
    setDiscountKind(voucher.discount_kind ?? "none");
    setDiscountValue(voucher.discount_value ? String(voucher.discount_value) : "");
    setDiscountRate(
      voucher.discount_exchange_rate
        ? String(voucher.discount_exchange_rate)
        : "",
    );
  }, [open, voucher]);

  if (!open) return null;

  async function handleSubmit(): Promise<void> {
    if (!supplierName.trim() || !voucherDate || saving) return;
    setSaving(true);
    try {
      await onSave({
        supplier_name: supplierName.trim(),
        voucher_date: voucherDate,
        receiving_gate: gate.trim(),
        discount_kind: Number(discountValue) > 0 ? discountKind : "none",
        discount_value: Number(discountValue) || 0,
        discount_exchange_rate:
          Number(discountValue) > 0 && discountKind === "baht"
            ? Number(discountRate) || null
            : null,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  }

  const discountNeedsRate =
    discountKind === "baht" &&
    Number(discountValue) > 0 &&
    !(Number(discountRate) > 0);
  const canSave =
    supplierName.trim().length > 0 &&
    voucherDate.length > 0 &&
    !discountNeedsRate;

  return (
    <Modal
      title="Edit voucher"
      subtitle={voucher.voucher_no}
      size="md"
      loading={saving}
      onClose={() => {
        if (!saving) onClose();
      }}
      onSubmit={() => void handleSubmit()}
      actions={
        <>
          <Button type="button" variant="secondary" size="md" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="md" loading={saving} disabled={!canSave}>
            Save
          </Button>
        </>
      }
    >
      <ModalSection title="Supplier">
        <div className="flex flex-col gap-3">
          <NamedInput
            list="suppliers"
            noun="supplier"
            label="Supplier"
            placeholder="e.g. Goody Supplier"
            value={supplierName}
            onChange={setSupplierName}
            required
          />
          <PlaceInput
            role="gate"
            label="Receiving gate"
            placeholder="Choose or type a gate"
            value={gate}
            onChange={setGate}
          />
        </div>
      </ModalSection>

      <ModalSection title="Discount">
        <DiscountInput
          kind={discountKind}
          value={discountValue}
          rate={discountRate}
          todayRate={todayRate}
          subtotal={voucherSubtotal(voucher)}
          onChange={(next) => {
            setDiscountKind(next.kind);
            setDiscountValue(next.value);
            setDiscountRate(next.rate);
          }}
        />
      </ModalSection>

      <ModalSection title="Voucher date">
        <Input
          label="Voucher date"
          id="voucher-date-input"
          type="date"
          required
          value={voucherDate}
          onChange={(e) => setVoucherDate(e.target.value)}
        />
      </ModalSection>
    </Modal>
  );
}

// Backwards compatibility alias
export const VoucherInfoDrawer = VoucherInfoDialog;
