import React from "react";
import { type Session } from "@renderer/lib/auth";
import { PurchasePage } from "../vouchers/PurchasePage";
import { type StandaloneReceivingTarget } from "../receiving/receivings";
import { CustomerDeliverPage } from "../customers/CustomerDeliverPage";
import { useHydrateMasterData } from "../masterData/masterData";
import {
  NewPurchasePage,
  type NewPurchasePrefill,
} from "../vouchers/NewPurchasePage";

export type RecordKind =
  | "newSale"
  | "newPurchase"
  | "whatToBuy"
  | "splitShipment"
  | "money"
  | "order"
  | "customerDeliver"
  | "voucher"
  | "shipment"
  | "receiving"
  | "customer"
  | "supplier"
  | "product";

interface RecordPrefill {
  customer?: string;
  orderDate?: string;
  deliveryBatchKey?: string;
  supplier?: string;
  stockCode?: string;
  quantity?: number;
  lines?: unknown[];
}

export interface ActiveRecord {
  kind: RecordKind;
  prefill?: RecordPrefill;
  id?: string | null;
  referenceNo?: string | null;
  /** For a voucher: which of its shipments to show first. */
  shipmentId?: string | null;
  /** For a voucher: which place on that shipment's route to show the count of first. */
  stopId?: string | null;
  focus?:
    | "items"
    | "payments"
    | "recordPayment"
    | "deliveries"
    | "allocate"
    | "deliver"
    | "ordered"
    | "shipped"
    | "arrived"
    | "paid"
    | "costs"
    | "stockIn"
    | "stockCount";
}

export function RecordHost({
  session,
  activeRecord,
  onClose,
  onOpenRecord,
  onOpenStandaloneReceiving,
  onUnsavedChange,
}: {
  session: Session;
  activeRecord: ActiveRecord | null;
  onClose: () => void;
  onOpenRecord?: (record: ActiveRecord) => void;
  onOpenStandaloneReceiving?: (
    target?: string | StandaloneReceivingTarget,
  ) => void;
  /** Whether the open order or voucher has edits that are not saved yet. */
  onUnsavedChange?: (dirty: boolean) => void;
}): React.JSX.Element | null {
  // Record pages can add a master-data product inline. Keep the shared product
  // catalog (and its authenticated session) ready even when the user has not
  // visited Today first.
  useHydrateMasterData(session);

  if (!activeRecord) return null;

  if (
    activeRecord.kind === "newPurchase" ||
    activeRecord.kind === "newSale" ||
    activeRecord.kind === "whatToBuy"
  ) {
    return (
      <NewPurchasePage
        key={
          activeRecord.id ||
          (activeRecord.prefill
            ? `purchase-${JSON.stringify(activeRecord.prefill)}`
            : "newPurchase")
        }
        session={session}
        prefill={activeRecord.prefill as NewPurchasePrefill | undefined}
        onBack={onClose}
        onUnsavedChange={onUnsavedChange}
      />
    );
  }

  if (
    activeRecord.kind === "customerDeliver" &&
    activeRecord.prefill?.customer
  ) {
    const initialTab =
      activeRecord.focus === "deliveries" ? "deliveries" : "items";
    return (
      <CustomerDeliverPage
        key={`customer-deliver-${activeRecord.prefill.customer}-${activeRecord.prefill.orderDate ?? "all"}`}
        session={session}
        customerName={activeRecord.prefill.customer}
        orderDate={activeRecord.prefill.orderDate ?? null}
        initialTab={initialTab}
        initialDeliveryBatchKey={activeRecord.prefill.deliveryBatchKey ?? null}
        onClose={onClose}
        onUnsavedChange={onUnsavedChange}
        onOpenVoucher={(voucherId) =>
          onOpenRecord?.({
            kind: "voucher",
            id: voucherId,
            focus: "ordered",
          })
        }
      />
    );
  }

  if (
    activeRecord.kind === "voucher" ||
    activeRecord.kind === "order" ||
    activeRecord.kind === "shipment" ||
    activeRecord.kind === "receiving"
  ) {
    const initialTab =
      activeRecord.kind === "shipment" || activeRecord.focus === "shipped"
        ? "shipped"
        : activeRecord.kind === "receiving" ||
            activeRecord.focus === "arrived" ||
            activeRecord.focus === "stockIn" ||
            activeRecord.focus === "stockCount"
          ? "arrived"
          : activeRecord.focus === "paid"
            ? "paid"
            : activeRecord.focus === "costs"
              ? "costs"
              : "ordered";

    return (
      <PurchasePage
        key={`voucher-${activeRecord.id ?? activeRecord.referenceNo}-${initialTab}`}
        session={session}
        voucherId={activeRecord.id}
        voucherNo={activeRecord.referenceNo}
        initialTab={initialTab}
        initialShipmentId={activeRecord.shipmentId}
        initialStopId={activeRecord.stopId}
        initialDeliverCustomer={
          activeRecord.focus === "deliver"
            ? (activeRecord.prefill?.customer ?? null)
            : null
        }
        onClose={onClose}
        onUnsavedChange={onUnsavedChange}
        onOpenStandaloneReceiving={onOpenStandaloneReceiving}
        onOpenRecord={(target) =>
          onOpenRecord?.({
            kind: target.kind,
            id: target.id,
            referenceNo: target.referenceNo,
          })
        }
      />
    );
  }

  return null;
}
