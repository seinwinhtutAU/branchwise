import { useExplainScreen } from "@renderer/components/features/explain/explainContext";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "@renderer/components/ui/Modal";
import { Select } from "@renderer/components/ui/Select";
import { type StandaloneReceivingTarget } from "../receiving/receivings";
import { UnsavedReporter } from "../shared/UnsavedReporter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useToast } from "@renderer/lib/useToast";
import { useAppSettings } from "@renderer/lib/appSettings";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { DangerConfirmDialog } from "@renderer/components/ui/DangerConfirmDialog";
import { SaveButton } from "@renderer/components/ui/SaveButton";
import { Spinner } from "@renderer/components/ui/Spinner";
import {
  ChevronLeftIcon,
  PencilIcon,
  PrinterIcon,
  TrashIcon,
  TruckIcon,
} from "@renderer/components/ui/icons";
import {
  RECEIVINGS_URL,
  SHIPMENTS_URL,
  SUPPLIER_VOUCHERS_URL,
  addSupplierVoucherPayment,
  deleteShipment,
  deleteSupplierVoucher,
  fetchVoucherReceivingSummary,
  getVoucherDeleteImpact,
  type VoucherDeleteImpact,
  receivingsFromWire,
  removeSupplierVoucherPayment,
  updateSupplierVoucherPayment,
  shipmentsFromWire,
  replaceReceivingCosts,
  replaceVoucherCosts,
  updateShipment,
  updateSupplierVoucher,
  vouchersFromWire,
  stockRecordsFromWire,
  WHOLESALE_STOCK_URL,
  type ReceivingWire,
  type ShipmentWire,
  type StockRecordWire,
  type SupplierVoucherWire,
} from "@renderer/components/features/wholesale/shared/api";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesaleReceivings,
  invalidateWholesaleShipments,
  invalidateWholesaleVouchers,
} from "@renderer/components/features/wholesale/shared/queryKeys";
import {
  paymentStatus,
  voucherAmount,
  voucherMovePlaces,
  voucherStage,
  type DiscountKind,
  type DiscountSetting,
  type SupplierVoucher,
  type SupplierVoucherLine,
} from "./supplierVouchers";
import {
  formatDate,
  formatKyat,
  paymentBalance,
  type SaveControl,
  combineSaves,
} from "@renderer/components/features/wholesale/shared/shared";
import {
  PAIRS_PER,
  formatTotalSets,
  type UnitConversions,
} from "@renderer/components/features/wholesale/shared/units";
import {
  gateStops,
  type Shipment,
  type ShipmentStop,
} from "../delivery/shipments";
import { type GateCount } from "../delivery/shipmentMapLayout";
import { ShipmentDetail } from "../delivery/ShipmentDetail";
import { ActionsMenu } from "../shared/ui";
import { type Receiving, type ReceivingCost } from "../receiving/receivings";
import { ReceivingCostsTable } from "../receiving/ReceivingCostsTable";
import { VoucherLinesTable } from "./VoucherLinesTable";
import { VoucherReceivingTable } from "./VoucherReceivingTable";
import { PrintDocumentModal } from "../shared/PrintDocumentModal";
import { VoucherPrintDocument } from "./VoucherPrintDocument";
import { PaymentsTab } from "../shared/PaymentsTab";
import { usePaymentDrafts } from "../shared/usePaymentDrafts";
import { VoucherInfoDrawer } from "./VoucherInfoDrawer";
import { type MapDelivery, type RouteWarehouseNode } from "../delivery/ShipmentMap";
import { voucherTransfersUrl, type StockTransfer } from "./stockTransfersApi";
import { AddSlipModal } from "./AddSlipModal";
import { PlaceInput } from "../shared/PlaceInput";
import { useRecentPlaceRoles } from "../masterData/masterData";
import {
  deleteVoucherPhoto,
  setVoucherCoverPhoto,
  updateVoucherReceivingGate,
  uploadVoucherPhoto,
} from "./supplierVouchersApi";
import { getProductImageUrl } from "../masterData/masterDataApi";
import { ProductPhotoViewerModal } from "../shared/ProductPhotoViewerModal";
import { splitBaht, voucherBaht } from "../shared/baht";
import { useDelayedDelete } from "../shared/useDelayedDelete";
import { PaymentBadge, VoucherStageBadge } from "./VoucherBadges";
import { type OpenRelated } from "../shared/relatedLookup";

export interface PurchasePageProps {
  session: Session;
  voucherId?: string | null;
  voucherNo?: string | null;
  initialTab?: "ordered" | "shipped" | "arrived" | "paid" | "costs";
  /** Which of the voucher's shipments to show first (from the Today page). */
  initialShipmentId?: string | null;
  /** Which place on that shipment's route to show the count of first. */
  initialStopId?: string | null;
  /** Customer to pre-open the batch delivery dialog for. */
  initialDeliverCustomer?: string | null;
  onClose: () => void;
  /** Reports whether the page has edits that are not saved yet. */
  onUnsavedChange?: (dirty: boolean) => void;
  /** Open another order from the list on a product line. */
  onOpenRecord?: OpenRelated;
  /** Jump to Standalone Receiving page. */
  onOpenStandaloneReceiving?: (
    target?: string | StandaloneReceivingTarget,
  ) => void;
}

export function PurchasePage({
  session,
  voucherId,
  voucherNo,
  initialTab = "ordered",
  initialShipmentId = null,
  initialStopId = null,
  onClose,
  onUnsavedChange,
  onOpenStandaloneReceiving,
}: PurchasePageProps): React.JSX.Element | null {
  const queryClient = useQueryClient();
  const showToast = useToast();
  const { settings } = useAppSettings(session);
  const recentPlaces = useRecentPlaceRoles(session);
  const [gateDraft, setGateDraft] = useState<string | null>(null);
  const [savingGate, setSavingGate] = useState(false);
  useEffect(() => {
    setGateDraft(null);
  }, [voucherId, voucherNo]);
  const todayRate = Number(settings?.today_exchange_rates?.THB) || 0;
  const delayedDelete = useDelayedDelete();

  const [activeStep, setActiveStep] = useState<
    "ordered" | "shipped" | "arrived" | "paid" | "costs"
  >(initialTab);
  const [moneySubTab, setMoneySubTab] = useState<"supplier" | "costs">(() =>
    initialTab === "costs" ? "costs" : "supplier",
  );
  useEffect(() => {
    setActiveStep(initialTab);
    if (initialTab === "costs" || initialTab === "paid") {
      setMoneySubTab(initialTab === "costs" ? "costs" : "supplier");
    }
  }, [initialTab]);
  const [savingBeforeLeave, setSavingBeforeLeave] = useState(false);
  const [routeToolbarEl, setRouteToolbarEl] = useState<HTMLDivElement | null>(null);

  // Modals & sub-drawers state
  const [infoDrawerOpen, setInfoDrawerOpen] = useState(false);
  const [leaveThen, setLeaveThen] = useState<(() => void) | null>(null);
  // Packages leaving a place another way, and packages counted at a stop (chosen on the route).
  const [slipOpen, setSlipOpen] = useState(false);
  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [photosModalOpen, setPhotosModalOpen] = useState(false);

  const vouchersQuery = useQuery({
    queryKey: voucherId
      ? [...WHOLESALE_QUERY_KEYS.vouchers, "detail", voucherId]
      : [...WHOLESALE_QUERY_KEYS.vouchers, "lookup", voucherNo ?? ""],
    initialData: () => {
      const cached = queryClient.getQueryData<SupplierVoucher[]>(
        WHOLESALE_QUERY_KEYS.vouchers,
      );
      if (!cached) return undefined;
      const match = voucherId
        ? cached.find((v) => v.voucher_id === voucherId)
        : voucherNo
          ? cached.find((v) => v.voucher_no === voucherNo)
          : undefined;
      return match ? [match] : undefined;
    },
    initialDataUpdatedAt: () =>
      queryClient.getQueryState(WHOLESALE_QUERY_KEYS.vouchers)?.dataUpdatedAt,
    queryFn: async () => {
      if (voucherId) {
        const single = await fetchJson<SupplierVoucherWire>(
          `${SUPPLIER_VOUCHERS_URL}/${encodeURIComponent(voucherId)}`,
          session,
        );
        return vouchersFromWire([single]);
      }
      if (voucherNo) {
        const rows = await fetchJson<SupplierVoucherWire[]>(
          `${SUPPLIER_VOUCHERS_URL}?search=${encodeURIComponent(voucherNo)}&page_size=20`,
          session,
        );
        return vouchersFromWire(rows);
      }
      return [];
    },
    enabled: Boolean(voucherId || voucherNo),
  });

  const voucher: SupplierVoucher | undefined = useMemo(() => {
    if (!vouchersQuery.data) return undefined;
    if (voucherId) {
      return vouchersQuery.data.find((v) => v.voucher_id === voucherId);
    }
    if (voucherNo) {
      return vouchersQuery.data.find((v) => v.voucher_no === voucherNo);
    }
    return undefined;
  }, [vouchersQuery.data, voucherId, voucherNo]);

  const voucherNoForLogistics = voucher?.voucher_no ?? "";
  const shipmentsQuery = useQuery({
    queryKey: [
      ...WHOLESALE_QUERY_KEYS.shipments,
      "voucher",
      voucherNoForLogistics,
    ],
    queryFn: () =>
      fetchJson<ShipmentWire[]>(
        `${SHIPMENTS_URL}?voucher_no=${encodeURIComponent(voucherNoForLogistics)}&page_size=100`,
        session,
      ),
    select: shipmentsFromWire,
    enabled: Boolean(voucherNoForLogistics),
  });

  const receivingsQuery = useQuery({
    queryKey: [
      ...WHOLESALE_QUERY_KEYS.receivings,
      "voucher",
      voucherNoForLogistics,
    ],
    queryFn: () =>
      fetchJson<ReceivingWire[]>(
        `${RECEIVINGS_URL}?voucher_no=${encodeURIComponent(voucherNoForLogistics)}&page_size=100`,
        session,
      ),
    select: receivingsFromWire,
    enabled: Boolean(voucherNoForLogistics),
  });

  // Takes part in explain mode; the reference tells the assistant which voucher to look up.
  useExplainScreen({
    tab: voucher ? `voucher ${voucher.voucher_no}` : null,
    branchId: null,
    dateFrom: null,
    dateTo: null,
  });

  const supplierPayments = useMemo(
    () =>
      (voucher?.payment.payments ?? []).filter(
        (p) => (p.direction ?? "supplier") !== "customer",
      ),
    [voucher?.payment.payments],
  );
  const paymentDrafts = usePaymentDrafts(supplierPayments, {
    update: (paymentId, edit) =>
      updateSupplierVoucherPayment(
        session,
        voucher?.voucher_id ?? "",
        paymentId,
        edit,
      ),
    add: (payment) =>
      addSupplierVoucherPayment(session, voucher?.voucher_id ?? "", payment),
    onSaved: () => invalidateWholesaleVouchers(queryClient),
  });
  const { paymentRows, readyNewPayments } = paymentDrafts;
  const paymentsChanged = paymentDrafts.changed;

  // What has been moved on from this voucher's places to a warehouse. The same query the Move
  // to warehouse page reads, so it is shared.
  const resolvedVoucherId = voucherId || voucher?.voucher_id || "";
  const voucherReceivingSummaryQuery = useQuery({
    queryKey: [
      ...WHOLESALE_QUERY_KEYS.vouchers,
      "receiving-summary",
      resolvedVoucherId,
    ],
    queryFn: () => fetchVoucherReceivingSummary(session, resolvedVoucherId),
    enabled: Boolean(resolvedVoucherId),
  });
  const transfersQuery = useQuery({
    queryKey: [
      ...WHOLESALE_QUERY_KEYS.transfers,
      "voucher",
      resolvedVoucherId,
    ],
    queryFn: () =>
      fetchJson<StockTransfer[]>(
        voucherTransfersUrl(resolvedVoucherId),
        session,
      ),
    enabled: Boolean(resolvedVoucherId),
  });
  // What is where, to say how much of this voucher's products is at a gate or warehouse.
  const stockQuery = useQuery({
    queryKey: WHOLESALE_QUERY_KEYS.stock,
    queryFn: () =>
      fetchJson<StockRecordWire[]>(
        `${WHOLESALE_STOCK_URL}?page_size=2000`,
        session,
      ),
    select: stockRecordsFromWire,
  });
  const voucherCodes = new Set(
    (voucher?.lines ?? []).map((line) => line.stock_code.trim().toLowerCase()),
  );
  const mapDelivery: MapDelivery = {
    here: (place) =>
      (stockQuery.data ?? [])
        .filter((record) =>
          voucherCodes.has(record.stock_code.trim().toLowerCase()),
        )
        .reduce(
          (sum, record) =>
            sum +
            record.locations
              .filter(
                (loc) =>
                  loc.location.trim().toLowerCase() ===
                  place.trim().toLowerCase(),
              )
              .reduce((inner, loc) => inner + loc.on_hand_pairs, 0),
          0,
        ),
  };

  // Find linked shipment and receiving
  // A voucher can go out in several shipments (the packages split over different routes or
  // days). The tabs show one at a time; the switch above them picks which.
  const voucherShipments: Shipment[] = useMemo(() => {
    if (!voucher || !shipmentsQuery.data) return [];
    return shipmentsQuery.data
      .filter((s) => s.voucher_no === voucher.voucher_no)
      .sort(
        (a, b) =>
          a.sent_on.localeCompare(b.sent_on) ||
          a.shipment_no.localeCompare(b.shipment_no),
      );
  }, [voucher, shipmentsQuery.data]);
  const [shipmentChoice, setShipmentChoice] = useState<string | null>(
    initialShipmentId,
  );
  const linkedShipment: Shipment | undefined = shipmentChoice
    ? voucherShipments.find((s) => s.shipment_id === shipmentChoice)
    : voucherShipments[0];

  // The place on the route whose count the At receiving gate and Cost tabs show: any place can
  // be counted, a gate normally is. Left unchosen, it is the shipment's first gate.
  const [stopChoice, setStopChoice] = useState<string | null>(initialStopId);
  const linkedStop: ShipmentStop | undefined = linkedShipment
    ? stopChoice
      ? linkedShipment.stops.find((stop) => stop.stop_id === stopChoice)
      : gateStops(linkedShipment)[0] ?? linkedShipment.stops[0]
    : undefined;

  const linkedReceiving: Receiving | undefined = useMemo(() => {
    if (!linkedShipment || !linkedStop || !receivingsQuery.data)
      return undefined;
    return receivingsQuery.data.find(
      (r) =>
        r.shipment_id === linkedShipment.shipment_id &&
        (r.stop_id
          ? r.stop_id === linkedStop.stop_id
          : linkedStop.is_gate && gateStops(linkedShipment).length === 1),
    );
  }, [linkedShipment, linkedStop, receivingsQuery.data]);

  // Costs are edited locally and saved with the Save button.
  const [costsDraft, setCostsDraft] = useState<ReceivingCost[]>(
    () => linkedReceiving?.costs ?? voucher?.costs ?? [],
  );
  const [savingCosts, setSavingCosts] = useState(false);
  const [savingLines, setSavingLines] = useState(false);
  const [linesSave, setLinesSave] = useState<SaveControl | null>(null);
  const [shipmentSave, setShipmentSave] = useState<SaveControl | null>(null);

  // Cascading delete with impact preview & type-to-confirm
  const [deleteImpact, setDeleteImpact] = useState<VoucherDeleteImpact | null>(null);
  const [isFetchingImpact, setIsFetchingImpact] = useState(false);
  const [isDeletingVoucher, setIsDeletingVoucher] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [shipmentDraft, setShipmentDraft] = useState<Shipment | null>(null);
  const [linesDraft, setLinesDraft] = useState<SupplierVoucherLine[] | null>(
    null,
  );
  const savedCosts =
    linkedReceiving && linkedReceiving.costs.length > 0
      ? linkedReceiving.costs
      : voucher?.costs?.length
        ? voucher.costs
        : (linkedReceiving?.costs ?? []);
  const costsDirty =
    JSON.stringify(costsDraft) !== JSON.stringify(savedCosts);

  function selectPlace(
    shipmentId: string,
    stopId: string | null,
    afterSelect?: () => void,
  ): void {
    if (
      shipmentId === linkedShipment?.shipment_id &&
      (stopId === null || stopId === linkedStop?.stop_id)
    ) {
      afterSelect?.();
      return;
    }
    const dirty = shipmentSave?.dirty || costsDirty;
    const change = (): void => {
      setShipmentChoice(shipmentId);
      setStopChoice(stopId);
      afterSelect?.();
    };
    if (dirty) setLeaveThen(() => change);
    else change();
  }
  function selectShipment(shipmentId: string): void {
    selectPlace(shipmentId, null);
  }

  const draftReceivingId = useRef<string | undefined>(undefined);
  useEffect(() => {
    const nextKey = linkedReceiving?.receiving_id;
    const changed = draftReceivingId.current !== nextKey;
    draftReceivingId.current = nextKey;
    if (changed || !costsDirty) setCostsDraft(savedCosts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedReceiving, voucher?.costs]);

  // Everything the header and the tab strip show follows what is typed on screen, before
  // Save changes: the shipment's fields, the product rows, the payments and the count.
  const liveShipments = voucherShipments.map((shipment) =>
    shipmentDraft?.shipment_id === shipment.shipment_id
      ? shipmentDraft
      : shipment,
  );
  const receivingSummary = voucherReceivingSummaryQuery.data;
  // Derived Gate received quantities & Warehouse nodes per gate stop for Route Map.
  const { placeCounts, warehousesByStopId } = useMemo(() => {
    const byGate = receivingSummary?.by_gate ?? [];
    const byGateLower = new Map(
      byGate.map((g) => [g.gate.trim().toLowerCase(), g]),
    );
    const countsOut: Record<string, GateCount> = {};
    const warehousesOut: Record<string, RouteWarehouseNode[]> = {};
    const rawConv = voucher?.lines[0]?.unit_conversions;
    const defaultConv: UnitConversions | undefined = rawConv
      ? {
          pair: rawConv.pair ?? PAIRS_PER.pair,
          set: rawConv.set ?? PAIRS_PER.set,
          dozen: rawConv.dozen ?? PAIRS_PER.dozen,
        }
      : undefined;

    for (const shipment of liveShipments) {
      const gatesOnShipment = gateStops(shipment);
      for (const stop of gatesOnShipment) {
        const matched =
          byGateLower.get(stop.stop_name.trim().toLowerCase()) ??
          (gatesOnShipment.length === 1 && byGate.length === 1
            ? byGate[0]
            : undefined);
        if (!matched) continue;
        if (matched.received_pairs > 0) {
          countsOut[stop.stop_id] = {
            receivedPairs: matched.received_pairs,
            unitConversions: defaultConv,
          };
        }
        if (matched.warehouses.length > 0) {
          warehousesOut[stop.stop_id] = matched.warehouses.map((w) => ({
            id: `${stop.stop_id}::wh::${w.location}`,
            gateStopId: stop.stop_id,
            location: w.location,
            quantityPairs: w.quantity_pairs,
            movedOn: w.moved_on,
          }));
        }
      }
    }
    return { placeCounts: countsOut, warehousesByStopId: warehousesOut };
  }, [liveShipments, receivingSummary, voucher?.lines]);

  if (vouchersQuery.isLoading) {
    return (
      <div className="flex h-96 w-full items-center justify-center">
        <Spinner className="w-8 h-8 text-brand" />
      </div>
    );
  }

  if (!voucher) {
    return (
      <div className="mx-auto flex h-96 w-full max-w-md flex-col items-center justify-center text-center">
        <h3 className="text-lg font-bold text-text-primary">
          Voucher not found
        </h3>
        <p className="mt-2 text-sm text-text-muted">
          The requested voucher could not be loaded.
        </p>
        <Button variant="primary" onClick={onClose} className="mt-4">
          Back
        </Button>
      </div>
    );
  }

  // A small dot on a tab when something on it is waiting for someone: no shipment yet, packages
  // that arrived and are not counted, or moves that the warehouse has not counted.
  const needsAction: Record<string, boolean> = {
    shipped: voucher.lines.length > 0 && liveShipments.length === 0,
    arrived:
      (receivingSummary?.by_gate ?? []).some((g) => g.waiting_pairs > 0) ||
      (transfersQuery.data ?? []).some((transfer) =>
        transfer.lines.some((line) => line.counted_quantity_pairs === null),
      ),
  };
  const packagesSent = liveShipments.reduce(
    (sum, s) => sum + s.total_packages,
    0,
  );
  // Cargo and packages come from the slips (the shipments), not from the voucher itself.
  const cargoNames = [
    ...new Set(liveShipments.map((s) => s.carrier_name.trim()).filter(Boolean)),
  ].join(", ");

  const livePaid =
    paymentRows.reduce((sum, p) => sum + p.amount, 0) +
    readyNewPayments.reduce((sum, p) => sum + p.amount, 0);

  const liveVoucher: SupplierVoucher = {
    ...voucher,
    lines: linesDraft ?? voucher.lines,
    total_quantity_pairs: linesDraft
      ? linesDraft.reduce((sum, line) => sum + line.quantity_pairs, 0)
      : voucher.total_quantity_pairs,
    received_quantity_pairs:
      receivingSummary?.total_received_pairs ??
      voucher.received_quantity_pairs ??
      0,
    payment: {
      ...voucher.payment,
      payments: [
        ...paymentRows,
        ...readyNewPayments.map((p) => ({ ...p, payment_id: p.draft_id })),
      ],
    },
  };
  const total = voucherAmount(liveVoucher);
  const liveBalance = paymentBalance(total, livePaid);
  // The same in Baht: what the supplier is owed, and what has been paid in Baht.
  const owedBaht = voucherBaht(liveVoucher.lines, {
    kind: liveVoucher.discount_kind,
    value: liveVoucher.discount_value ?? 0,
  });
  const paidBaht = splitBaht([...paymentRows, ...readyNewPayments]);

  // Handlers
  async function handleSaveLines(
    lines: SupplierVoucherLine[],
    note: string,
    discountNext?: DiscountSetting,
  ): Promise<boolean> {
    if (!voucher || savingLines) return false;
    setSavingLines(true);
    try {
      await updateSupplierVoucher(session, voucher.voucher_id, {
        version_id: voucher.version_id,
        supplier_id: voucher.supplier_id,
        supplier_name: voucher.supplier_name,
        voucher_date: voucher.voucher_date,
        note,
        ...(discountNext
          ? {
              discount_kind: discountNext.kind,
              discount_value: discountNext.value,
              discount_exchange_rate: discountNext.rate ?? null,
            }
          : {}),
        lines,
      });
      await invalidateWholesaleVouchers(queryClient);
      showToast("success", "Products saved.");
      return true;
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not save products.",
      );
      return false;
    } finally {
      setSavingLines(false);
    }
  }

  function handleRemoveLines(lineIds: ReadonlySet<string>): void {
    if (!voucher) return;
    const group = voucher.lines.filter((line) => lineIds.has(line.voucher_line_id));
    if (!group.length) return;
    if (group.some((line) => (line.received_quantity_pairs ?? 0) > 0)) {
      showToast(
        "error",
        "Products have already arrived for this line. Cannot remove.",
      );
      return;
    }
    if (group.some((line) => (line.lost_quantity_pairs ?? 0) > 0)) {
      showToast(
        "error",
        "This product has a short quantity recorded. Cannot remove.",
      );
      return;
    }
    if (voucher.lines.length === group.length) {
      showToast(
        "error",
        "A voucher needs at least one product. Delete the voucher instead.",
      );
      return;
    }
    delayedDelete.scheduleDelete({
      id: group[0].voucher_line_id,
      item: group[0].voucher_line_id,
      label: `Product ${group[0].stock_code}`,
      verb: "removed",
      onDelete: async () => {
        await updateSupplierVoucher(session, voucher.voucher_id, {
          version_id: voucher.version_id,
          supplier_id: voucher.supplier_id,
          supplier_name: voucher.supplier_name,
          voucher_date: voucher.voucher_date,
          lines: voucher.lines.filter((l) => !lineIds.has(l.voucher_line_id)),
        });
        await invalidateWholesaleVouchers(queryClient);
      },
    });
  }

  async function handleSaveGate(skipVersionCheck = false): Promise<boolean> {
    if (!voucher || !gateDraft?.trim()) return false;
    setSavingGate(true);
    try {
      await updateVoucherReceivingGate(
        session,
        voucher.voucher_id,
        gateDraft.trim(),
        skipVersionCheck ? undefined : voucher.version_id,
      );
      await Promise.all([
        invalidateWholesaleVouchers(queryClient),
        invalidateWholesaleReceivings(queryClient),
        invalidateWholesaleShipments(queryClient),
      ]);
      setGateDraft(null);
      showToast("success", "Receiving gate, route and receiving records updated.");
      return true;
    } catch (error) {
      showToast("error", error instanceof Error ? error.message : "Could not update receiving gate.");
      return false;
    } finally {
      setSavingGate(false);
    }
  }

  async function handleSaveInfo(patch: {
    supplier_name: string;
    voucher_date: string;
    receiving_gate: string;
    discount_kind: DiscountKind;
    discount_value: number;
    discount_exchange_rate: number | null;
  }): Promise<void> {
    if (!voucher) return;
    try {
      await updateSupplierVoucher(session, voucher.voucher_id, {
        version_id: voucher.version_id,
        supplier_id: patch.supplier_name.trim().toLowerCase() === voucher.supplier_name.trim().toLowerCase()
          ? voucher.supplier_id
          : null,
        ...patch,
        lines: voucher.lines,
      });
      if (
        patch.receiving_gate.trim() &&
        patch.receiving_gate.trim() !== (voucher.receiving_gate ?? "").trim()
      ) {
        await updateVoucherReceivingGate(
          session,
          voucher.voucher_id,
          patch.receiving_gate.trim(),
        );
      }
      await Promise.all([
        invalidateWholesaleVouchers(queryClient),
        invalidateWholesaleReceivings(queryClient),
        invalidateWholesaleShipments(queryClient),
      ]);
      showToast("success", "Voucher details updated.");
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update voucher.",
      );
    }
  }

  function handleDeletePaymentWithUndo(
    paymentId: string,
    paymentAmount: number,
  ): void {
    if (!voucher) return;
    delayedDelete.scheduleDelete({
      id: paymentId,
      item: { voucherId: voucher.voucher_id, paymentId },
      label: `Payment of ${formatKyat(paymentAmount)}`,
      verb: "removed",
      onDelete: async ({ voucherId, paymentId }) => {
        await removeSupplierVoucherPayment(session, voucherId, paymentId);
        await invalidateWholesaleVouchers(queryClient);
      },
    });
  }

  async function handleOpenDeleteModal(): Promise<void> {
    if (!voucher) return;
    setIsDeleteModalOpen(true);
    setIsFetchingImpact(true);
    try {
      const impact = await getVoucherDeleteImpact(session, voucher.voucher_id);
      setDeleteImpact(impact);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not load delete details.",
      );
      setIsDeleteModalOpen(false);
    } finally {
      setIsFetchingImpact(false);
    }
  }

  async function handleConfirmDeleteVoucher(): Promise<void> {
    if (!voucher) return;
    setIsDeletingVoucher(true);
    try {
      await deleteSupplierVoucher(session, voucher.voucher_id, true);
      await invalidateWholesaleVouchers(queryClient);
      showToast("success", `Voucher ${voucher.voucher_no} permanently deleted.`);
      setIsDeleteModalOpen(false);
      onClose();
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not delete voucher.",
      );
    } finally {
      setIsDeletingVoucher(false);
    }
  }

  // Shipment handlers
  async function handleSaveShipment(
    updated: Shipment,
  ): Promise<Shipment | void> {
    if (!linkedShipment) return;
    try {
      const saved = await updateShipment(session, linkedShipment.shipment_id, {
        carrier_name: updated.carrier_name,
        sent_on: updated.sent_on,
        total_packages: updated.total_packages,
        total_quantity_pairs: updated.total_quantity_pairs,
        total_unit: updated.total_unit,
        stops: updated.stops,
      });
      await Promise.all([
        invalidateWholesaleVouchers(queryClient),
        invalidateWholesaleShipments(queryClient),
      ]);
      showToast("success", "Shipment updated.");
      return saved;
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update shipment.",
      );
      throw err;
    }
  }

  function handleDeleteShipmentWithUndo(): void {
    if (!linkedShipment) return;
    delayedDelete.scheduleDelete({
      id: linkedShipment.shipment_id,
      item: linkedShipment.shipment_id,
      label: `Shipment ${linkedShipment.shipment_no}`,
      onDelete: async (id) => {
        await deleteShipment(session, id);
        await Promise.all([
          invalidateWholesaleVouchers(queryClient),
          invalidateWholesaleShipments(queryClient),
        ]);
      },
    });
  }

  const summaryGates = (receivingSummary?.by_gate ?? [])
    .map((g) => g.gate.trim())
    .filter(Boolean);
  const routeGates = [
    ...new Set(
      liveShipments
        .flatMap((s) => gateStops(s))
        .map((stop) => stop.stop_name.trim())
        .filter(Boolean),
    ),
  ];
  const currentGate =
    (voucher?.receiving_gate ?? "").trim() ||
    (summaryGates.length === 1 ? summaryGates[0] : "") ||
    (routeGates.length === 1 ? routeGates[0] : "");
  const gateDirty = gateDraft !== null && gateDraft.trim() !== currentGate;

  // One Save button in the header: it saves every tab that has changes, not only the open one, in
  // the order the goods travel (products, gate, shipment, payments, costs).
  const headerSave: SaveControl = combineSaves([
    linesSave,
    {
      dirty: gateDirty,
      canSave: Boolean(gateDraft?.trim()),
      saving: savingGate,
      save: () => handleSaveGate(Boolean(linesSave?.dirty)),
    },
    linkedShipment ? shipmentSave : null,
    {
      dirty: paymentsChanged,
      canSave: Math.round(liveBalance) >= 0,
      saving: paymentDrafts.saving,
      save: () => paymentDrafts.save(total),
    },
    {
      dirty: costsDirty,
      saving: savingCosts,
      save: () => handleSaveCosts(),
    },
  ]);

  async function handleSaveCosts(): Promise<boolean> {
    setSavingCosts(true);
    try {
      if (linkedReceiving) {
        const saved = await replaceReceivingCosts(
          session,
          linkedReceiving.receiving_id,
          costsDraft,
        );
        if (saved?.costs) setCostsDraft(saved.costs);
      } else if (voucher) {
        const saved = await replaceVoucherCosts(
          session,
          voucher.voucher_id,
          costsDraft,
        );
        if (saved?.costs) setCostsDraft(saved.costs);
      }
      await Promise.all([
        invalidateWholesaleVouchers(queryClient),
        invalidateWholesaleReceivings(queryClient),
      ]);
      showToast("success", "Transport costs saved.");
      return true;
    } catch (err) {
      showToast(
        "error",
        err instanceof Error
          ? err.message
          : "Could not save transportation costs.",
      );
      return false;
    } finally {
      setSavingCosts(false);
    }
  }

  return (
    <div className="-mx-3.5 sm:-mx-4.5 -my-3 sm:-my-3.5 flex flex-1 flex-col bg-bg-base overflow-hidden text-text-primary">
      {/* Top Header */}
      <header className="relative z-30 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border bg-bg-raised/70 px-3 py-2 backdrop-blur-sm sm:px-6">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="text-text-muted hover:text-text-primary gap-1.5 -ml-2"
          >
            <ChevronLeftIcon className="w-4 h-4" />
            <span>Back</span>
          </Button>
          <div className="h-5 w-px bg-border" />
          <div className="min-w-0 flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h2 className="text-lg font-bold text-text-primary font-mono">
                {voucher.voucher_no}
              </h2>
              <VoucherStageBadge
                stage={voucherStage(
                  liveVoucher,
                  liveShipments,
                  transfersQuery.data ?? [],
                )}
                places={voucherMovePlaces(
                  liveVoucher.voucher_id,
                  transfersQuery.data ?? [],
                )}
              />
              <PaymentBadge status={paymentStatus(liveVoucher)} />
            </div>
            <div className="flex flex-wrap items-center text-xs text-text-secondary">
              <span className="py-0.5 pr-2">
                Date:{" "}
                <span className="font-mono">
                  {formatDate(voucher.voucher_date)}
                </span>
              </span>
              <span className="border-l border-border px-2">
                Supplier:{" "}
                <span className="font-semibold text-text-primary">
                  {voucher.supplier_name}
                </span>
              </span>
              <span className="border-l border-border px-2">
                Quantity: {formatTotalSets(liveVoucher.total_quantity_pairs)}
              </span>
              <span className="border-l border-border px-2">
                Supplier packages:{" "}
                {packagesSent > 0
                  ? `${packagesSent} package${packagesSent === 1 ? "" : "s"}`
                  : "—"}
              </span>
              <span className="border-l border-border pl-2">
                Carrier: {cargoNames || "—"}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <SaveButton
            dirty={headerSave.dirty}
            saving={headerSave.saving}
            canSave={headerSave.canSave !== false}
            onSave={() => headerSave.save()}
            title={
              headerSave.canSave === false
                ? Math.round(liveBalance) < 0
                  ? "Payments cannot exceed the total amount."
                  : "A row in one of the tabs is not filled in yet."
                : undefined
            }
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setPrintModalOpen(true)}
            className="gap-1.5"
            title="Print or export voucher as PDF"
          >
            <PrinterIcon className="h-4 w-4" />
            <span className="hidden sm:inline">Print / PDF</span>
          </Button>
          <ActionsMenu
            ariaLabel="Voucher actions"
            items={[
              {
                key: "edit",
                label: "Edit voucher details",
                icon: <PencilIcon className="h-3.5 w-3.5" />,
                onSelect: () => setInfoDrawerOpen(true),
              },
              {
                key: "delete",
                label: "Permanently delete voucher",
                icon: <TrashIcon className="h-3.5 w-3.5" />,
                danger: true,
                onSelect: () => void handleOpenDeleteModal(),
              },
            ]}
          />
        </div>
      </header>

      <UnsavedReporter
        dirty={Boolean(
          linesSave?.dirty ||
          gateDirty ||
          shipmentSave?.dirty ||
          costsDirty ||
          paymentsChanged,
        )}
        onChange={onUnsavedChange}
      />
      {leaveThen && (
        <Modal
          title="Save changes before switching?"
          size="sm"
          busy={savingBeforeLeave}
          onClose={() => setLeaveThen(null)}
          actions={
            <>
              <Button variant="ghost" onClick={() => setLeaveThen(null)} disabled={savingBeforeLeave}>
                Keep editing
              </Button>
              <Button variant="secondary" disabled={savingBeforeLeave} onClick={() => {
                const next = leaveThen;
                if (linkedReceiving) {
                  setCostsDraft(linkedReceiving.costs);
                }
                setLeaveThen(null);
                next();
              }}>
                Discard changes
              </Button>
              <Button loading={savingBeforeLeave} disabled={headerSave.canSave === false} onClick={async () => {
                setSavingBeforeLeave(true);
                try {
                  if ((await headerSave.save()) !== false) {
                    const next = leaveThen;
                    setLeaveThen(null);
                    next();
                  }
                } finally {
                  setSavingBeforeLeave(false);
                }
              }}>
                Save and switch
              </Button>
            </>
          }
        >
          <p>Save your edits, or discard them before changing the shipment or place.</p>
        </Modal>
      )}

      {/* Tab strip: 3 clean top-level tabs */}
      <div
        role="tablist"
        className="flex gap-6 overflow-x-auto no-scrollbar border-b border-border bg-bg-base px-3 pt-2 sm:px-6"
      >
        {(
          [
            {
              id: "ordered" as const,
              label: "Items & customers",
              isActive: activeStep === "ordered",
              hasError: false,
              hasWarning: needsAction.ordered,
              onSelect: () => setActiveStep("ordered"),
            },
            {
              id: "logistics" as const,
              label: "Shipping & receiving",
              isActive: activeStep === "shipped" || activeStep === "arrived",
              hasError: false,
              hasWarning: needsAction.shipped || needsAction.arrived,
              onSelect: () => {
                if (activeStep !== "shipped" && activeStep !== "arrived") {
                  setActiveStep("shipped");
                }
              },
            },
            {
              id: "money" as const,
              label: "Payments & costs",
              isActive: activeStep === "paid" || activeStep === "costs",
              hasError: false,
              hasWarning: needsAction.paid || needsAction.costs,
              onSelect: () => {
                if (activeStep !== "paid" && activeStep !== "costs") {
                  setActiveStep("paid");
                  setMoneySubTab("supplier");
                }
              },
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={tab.isActive}
            onClick={tab.onSelect}
            className={cn(
              "border-b-2 px-1 pb-3 pt-2.5 text-sm font-semibold transition-colors",
              tab.isActive
                ? "border-brand text-brand"
                : "border-transparent text-text-muted hover:border-brand hover:text-brand",
            )}
          >
            {tab.label}
            {tab.hasError ? (
              <span
                role="img"
                aria-label="Does not match the voucher"
                className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-error align-middle"
              />
            ) : (
              tab.hasWarning && (
                <span
                  role="img"
                  aria-label="Needs attention"
                  className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-warning align-middle"
                />
              )
            )}
          </button>
        ))}
      </div>

      {/* Main Content Body */}
      <div
        className={cn(
          "flex-1 p-6",
          activeStep === "ordered" || activeStep === "arrived"
            ? "flex min-h-0 flex-col overflow-hidden"
            : "overflow-y-auto",
        )}
      >
        {/* STEP 1: ORDERED */}
        <section
          className={cn(
            "-m-6 flex h-full min-h-0 flex-1 flex-col",
            activeStep !== "ordered" && "hidden",
          )}
        >
          <VoucherLinesTable
            lines={voucher.lines}
            todayRate={todayRate}
            discount={{
              kind: voucher.discount_kind ?? "none",
              value: voucher.discount_value ?? 0,
              rate: voucher.discount_exchange_rate,
            }}
            note={voucher.note ?? ""}
            saving={savingLines}
            isPending={(lineId) => delayedDelete.isPending(lineId)}
            onSave={handleSaveLines}
            onSaveControl={setLinesSave}
            onDraftLines={setLinesDraft}
            onRemoveLines={handleRemoveLines}
            voucherPhotoCount={liveVoucher.photo_urls?.length ?? 0}
            voucherPhotoUrls={liveVoucher.photo_urls ?? []}
            voucherCoverUrl={
              liveVoucher.cover_photo_url ??
              liveVoucher.photo_urls?.[liveVoucher.photo_urls.length - 1] ??
              null
            }
            onOpenPhotos={() => setPhotosModalOpen(true)}
            onAddPhotos={async (files) => {
              let latest: SupplierVoucherWire | null = null;
              for (const file of files) {
                latest = await uploadVoucherPhoto(session, liveVoucher.voucher_id, file);
              }
              if (latest) {
                const detailKey = voucherId
                  ? [...WHOLESALE_QUERY_KEYS.vouchers, "detail", voucherId]
                  : [...WHOLESALE_QUERY_KEYS.vouchers, "lookup", voucherNo ?? ""];
                queryClient.setQueryData<SupplierVoucher[]>(detailKey, [latest]);
                await invalidateWholesaleVouchers(queryClient);
              }
            }}
            onDeletePhoto={async (rawUrl) => {
              const updated = await deleteVoucherPhoto(
                session,
                liveVoucher.voucher_id,
                rawUrl,
              );
              const detailKey = voucherId
                ? [...WHOLESALE_QUERY_KEYS.vouchers, "detail", voucherId]
                : [...WHOLESALE_QUERY_KEYS.vouchers, "lookup", voucherNo ?? ""];
              queryClient.setQueryData<SupplierVoucher[]>(detailKey, [updated]);
              await invalidateWholesaleVouchers(queryClient);
            }}
          />
        </section>

        {/* Delivery workspace: a single focused view, with drafts kept mounted. */}
        {(() => {
          const logisticsSteps = [
            {
              id: "shipped" as const,
              label: "1. Route",
              hasError: false,
              hasWarning: needsAction.shipped,
            },
            {
              id: "arrived" as const,
              label: "2. Receiving",
              hasError: false,
              hasWarning: needsAction.arrived,
            },
          ] as const;
          return (
        <div className={cn("flex min-h-0 flex-col", activeStep === "arrived" && "flex-1", !["shipped", "arrived"].includes(activeStep) && "hidden")}>
          <div className="-mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border pb-2.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
              <div
                role="tablist"
                aria-label="Shipment route"
                className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border bg-bg-subtle p-0.5"
              >
                {logisticsSteps.map((step) => {
                  const isCurrent = activeStep === step.id;
                  return (
                    <Button
                      key={step.id}
                      type="button"
                      role="tab"
                      aria-selected={isCurrent}
                      size="sm"
                      variant={isCurrent ? "primary" : "ghost"}
                      onClick={() => setActiveStep(step.id)}
                      className={cn(
                        "h-7 rounded-md px-3 text-xs font-semibold",
                        !isCurrent && "text-text-secondary hover:bg-bg-base",
                      )}
                    >
                      <span>{step.label}</span>
                      {step.hasError ? (
                        <span
                          role="img"
                          aria-label="Does not match the voucher"
                          className={cn(
                            "ml-1.5 inline-block h-1.5 w-1.5 rounded-full",
                            isCurrent ? "bg-white" : "bg-error",
                          )}
                        />
                      ) : (
                        step.hasWarning && (
                          <span
                            role="img"
                            aria-label="Needs attention"
                            className={cn(
                              "ml-1.5 inline-block h-1.5 w-1.5 rounded-full",
                              isCurrent ? "bg-white/90" : "bg-warning",
                            )}
                          />
                        )
                      )}
                    </Button>
                  );
                })}
              </div>

              {activeStep === "arrived" && voucher && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="flex items-center gap-2">
                    <span className="whitespace-nowrap font-medium text-text-secondary">
                      Gate
                    </span>
                    <span className="block w-52">
                      <PlaceInput
                        role="gate"
                        label=""
                        size="sm"
                        value={gateDraft ?? currentGate}
                        onChange={setGateDraft}
                        prioritize={recentPlaces.gates}
                        disabled={savingGate}
                        placeholder="Choose receiving gate"
                      />
                    </span>
                  </label>
                  {gateDirty && (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={savingGate}
                        disabled={!gateDraft.trim()}
                        onClick={() => void handleSaveGate(Boolean(linesSave?.dirty))}
                      >
                        Save gate
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={savingGate}
                        onClick={() => setGateDraft(null)}
                      >
                        Cancel
                      </Button>
                    </>
                  )}
                </div>
              )}

              <div
                ref={setRouteToolbarEl}
                className={cn(
                  "flex flex-wrap items-center gap-x-3 gap-y-2 text-xs [&_label]:whitespace-nowrap",
                  activeStep !== "shipped" && "hidden",
                )}
              />
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {voucherShipments.length > 1 && (
                <Select aria-label="Shipment" size="sm" value={linkedShipment?.shipment_id ?? ""}
                  onChange={(event) => selectShipment(event.target.value)}>
                  {voucherShipments.map((shipment) => (
                    <option key={shipment.shipment_id} value={shipment.shipment_id}>
                      {shipment.carrier_name.trim()
                        ? `${shipment.carrier_name.trim()} · ${formatDate(shipment.sent_on)}`
                        : formatDate(shipment.sent_on)}
                    </option>
                  ))}
                </Select>
              )}
              {activeStep === "shipped" &&
                linkedShipment &&
                !delayedDelete.isPending(linkedShipment.shipment_id) && (
                  <ActionsMenu
                    ariaLabel="Shipment actions"
                    items={[
                      {
                        key: "add-shipment",
                        label: "Add another shipment",
                        icon: <TruckIcon className="h-3.5 w-3.5" />,
                        onSelect: () => setSlipOpen(true),
                      },
                      {
                        key: "delete-shipment",
                        label: "Delete shipment",
                        icon: <TrashIcon className="h-3.5 w-3.5" />,
                        danger: true,
                        onSelect: () => handleDeleteShipmentWithUndo(),
                      },
                    ]}
                  />
                )}
            </div>
          </div>
          {shipmentsQuery.isLoading && (
            <div className="flex items-center gap-2 py-5 text-sm text-text-secondary"><Spinner className="h-4 w-4" /> Loading shipment details…</div>
          )}
          {shipmentsQuery.isError && (
            <div role="alert" className="my-4 flex flex-wrap items-center justify-between gap-3 text-sm text-error">
              <span>Could not load shipment details.</span>
              <Button size="sm" variant="secondary" onClick={() => { void shipmentsQuery.refetch(); }}>Try again</Button>
            </div>
          )}
          {((shipmentChoice && !linkedShipment && !shipmentsQuery.isLoading && !shipmentsQuery.isError) ||
            (stopChoice && linkedShipment && !linkedStop && !shipmentsQuery.isLoading)) && (
            <div role="alert" className="my-4 flex flex-wrap items-center justify-between gap-3 text-sm text-error">
              <span>The requested shipment or place is no longer available.</span>
              <Button size="sm" variant="secondary" onClick={() => { setShipmentChoice(null); setStopChoice(null); setActiveStep("shipped"); }}>View available shipments</Button>
            </div>
          )}
          <section className={cn("pt-3.5", activeStep !== "shipped" && "hidden")} aria-label="Shipment route">
            {linkedShipment && !delayedDelete.isPending(linkedShipment.shipment_id) ? (
                  <ShipmentDetail
                    shipment={linkedShipment}
                    isActive={activeStep === "shipped"}
                    onSave={handleSaveShipment}
                    onSaveControl={setShipmentSave}
                    onDraftChange={setShipmentDraft}
                    siblings={liveShipments}
                    onSelectShipment={selectShipment}
                    onOpenCount={(stopId) => {
                      if (linkedShipment) selectPlace(linkedShipment.shipment_id, stopId, () => setActiveStep("arrived"));
                    }}
                    counts={placeCounts}
                    warehousesByStopId={warehousesByStopId}
                    delivery={mapDelivery}
                    toolbarTarget={routeToolbarEl}
                  />
            ) : !shipmentChoice && !shipmentsQuery.isLoading && !shipmentsQuery.isError ? (
              <div className="flex min-h-48 flex-col items-start justify-center gap-3">
                <h3 className="text-base font-semibold">Add a shipment to start tracking</h3>
                <p className="text-sm text-text-secondary">Record the carrier and packages, then follow their route.</p>
                <Button size="sm" onClick={() => setSlipOpen(true)}><TruckIcon className="mr-1.5 h-4 w-4" />Add shipment</Button>
              </div>
            ) : null}
          </section>
          <section
            className={cn(
              "flex min-h-0 flex-1 flex-col gap-3 pt-3.5",
              activeStep !== "arrived" && "hidden",
            )}
            aria-label="Receiving"
          >
            <VoucherReceivingTable
              session={session}
              summary={receivingSummary}
              loading={voucherReceivingSummaryQuery.isLoading}
              onOpenStandaloneReceiving={onOpenStandaloneReceiving}
            />
          </section>
        </div>
          );
        })()}

        {/* STEP 3: MONEY & COSTS — Supplier payments and Transport costs. */}
        <section
          className={cn(
            "-m-6 flex min-h-0 flex-1 flex-col",
            activeStep !== "paid" && activeStep !== "costs" && "hidden",
          )}
        >
          {(() => {
            const currentMoneyView =
              activeStep === "costs" ? "costs" : moneySubTab;
            return (
              <>
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-bg-base px-6 py-3">
                  <div
                    role="tablist"
                    aria-label="Money and costs"
                    className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-bg-subtle p-0.5"
                  >
                    {(
                      [
                        { id: "supplier" as const, label: "Supplier payments" },
                        { id: "costs" as const, label: "Transport costs" },
                      ] as const
                    ).map((tab) => {
                      const isCurrent = currentMoneyView === tab.id;
                      return (
                        <Button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={isCurrent}
                          size="sm"
                          variant={isCurrent ? "primary" : "ghost"}
                          onClick={() => {
                            setMoneySubTab(tab.id);
                            setActiveStep(
                              tab.id === "costs" ? "costs" : "paid",
                            );
                          }}
                          className={cn(
                            "h-7 rounded-md px-3 text-xs font-semibold",
                            !isCurrent &&
                              "text-text-secondary hover:bg-bg-base",
                          )}
                        >
                          {tab.label}
                        </Button>
                      );
                    })}
                  </div>
                </div>
                {currentMoneyView === "supplier" ? (
                  <PaymentsTab
                    baht={{
                      total: owedBaht.baht,
                      paid: paidBaht.baht,
                      balance:
                        Math.round((owedBaht.baht - paidBaht.baht) * 100) / 100,
                      paidKyatOnly: paidBaht.kyatOnly,
                    }}
                    total={total}
                    paid={livePaid}
                    balance={liveBalance}
                    paidLabel="Paid"
                    balanceLabel="Left to pay"
                    todayRate={todayRate}
                    savedPayments={supplierPayments}
                    newPayments={paymentDrafts.newPayments}
                    setNewPayments={paymentDrafts.setNewPayments}
                    paymentEdits={paymentDrafts.paymentEdits}
                    setPaymentEdits={paymentDrafts.setPaymentEdits}
                    hidePendingRows
                    multilineNote
                    isPending={(id) => delayedDelete.isPending(id)}
                    onDeletePayment={handleDeletePaymentWithUndo}
                  />
                ) : (
                  <ReceivingCostsTable
                    receiving={linkedReceiving}
                    defaultStage={voucher.receiving_gate}
                    defaultDate={voucher.voucher_date}
                    costs={costsDraft}
                    todayRate={todayRate}
                    onChange={setCostsDraft}
                    dirty={costsDirty}
                    saving={savingCosts}
                  />
                )}
              </>
            );
          })()}
        </section>
      </div>

      {/* Sub Modals */}
      <VoucherInfoDrawer
        open={infoDrawerOpen}
        voucher={voucher}
        todayRate={todayRate}
        onClose={() => setInfoDrawerOpen(false)}
        onSave={handleSaveInfo}
      />

      {slipOpen && (
        <AddSlipModal
          session={session}
          voucher={voucher}
          onClose={() => setSlipOpen(false)}
          onDone={() =>
            Promise.all([
              invalidateWholesaleVouchers(queryClient),
              invalidateWholesaleShipments(queryClient),
            ]).then(() => undefined)
          }
        />
      )}

      {/* Print / Export PDF Modal */}
      <PrintDocumentModal
        open={printModalOpen}
        onClose={() => setPrintModalOpen(false)}
        title={`Print Voucher ${liveVoucher.voucher_no}`}
        filename={`Voucher_${liveVoucher.voucher_no}.pdf`}
      >
        <VoucherPrintDocument voucher={voucherShipments.length ? {
          ...liveVoucher,
          carrier_name: [...new Set(voucherShipments.map((shipment) => shipment.carrier_name).filter(Boolean))].join(", "),
          total_packages: voucherShipments.reduce((sum, shipment) => sum + shipment.total_packages, 0),
        } : liveVoucher} />
      </PrintDocumentModal>

      {isDeleteModalOpen && voucher && (
        <DangerConfirmDialog
          isOpen={isDeleteModalOpen}
          title={`Permanently delete voucher ${voucher.voucher_no}`}
          description={`Are you sure you want to permanently delete supplier voucher "${voucher.voucher_no}"? All linked receivings, shipments, payments, and stock records will be reviewed.`}
          impactTitle="Affected Data Summary"
          impactItems={
            deleteImpact
              ? [
                  {
                    label: "Ordered Items",
                    count: `${deleteImpact.lines_count} lines (${deleteImpact.total_ordered_pairs} pairs)`,
                    detail: `Supplier: ${deleteImpact.supplier_name}`,
                    severity: "danger",
                  },
                  ...(deleteImpact.receivings.length > 0
                    ? [
                        {
                          label: "Linked Gate Receivings",
                          count: `${deleteImpact.receivings.length} receiving(s)`,
                          detail: deleteImpact.receivings
                            .map(
                              (r) =>
                                `${r.receiving_no} (${r.total_quantity_pairs} pairs, ${r.packages_count} pkgs)`,
                            )
                            .join("; "),
                          severity: "danger" as const,
                        },
                      ]
                    : []),
                  ...(deleteImpact.shipments.length > 0
                    ? [
                        {
                          label: "Linked Shipments",
                          count: `${deleteImpact.shipments.length} shipment(s)`,
                          detail: deleteImpact.shipments
                            .map(
                              (s) =>
                                `${s.shipment_no} (${s.carrier_name}, ${s.total_packages} pkgs)`,
                            )
                            .join("; "),
                          severity: "danger" as const,
                        },
                      ]
                    : []),
                  ...(deleteImpact.delivered_movements_count
                    ? [{
                        label: "Customer deliveries",
                        count: `${deleteImpact.delivered_movements_count} deliveries`,
                        detail: formatTotalSets(deleteImpact.delivered_pairs ?? 0),
                        severity: "danger" as const,
                      }]
                    : []),
                  ...(deleteImpact.write_offs?.length
                    ? [{
                        label: "Recorded issues and quantity changes",
                        count: `${deleteImpact.write_offs.length} records`,
                        detail: deleteImpact.write_offs.map((entry) => entry.description || entry.reference).join(", "),
                        severity: "danger" as const,
                      }]
                    : []),
                  ...(deleteImpact.payments.length > 0
                    ? [
                        {
                          label: "Recorded payments",
                          count: `${deleteImpact.payments.length} payment(s)`,
                          detail: deleteImpact.payments
                            .map((p) => `${p.direction === "customer" ? "Customer" : "Supplier"} ${formatKyat(p.amount)} (${p.paid_on})`)
                            .join(", "),
                          severity: "danger" as const,
                        },
                      ]
                    : []),
                  ...(deleteImpact.stock_rollbacks.length > 0
                    ? [
                        {
                          label: "Warehouse Stock Changes",
                          count: `${deleteImpact.stock_rollbacks.length} product(s)`,
                          detail: deleteImpact.stock_rollbacks
                            .map(
                              (s) =>
                                `${s.stock_code}: -${s.pairs_to_remove} pairs (on-hand: ${s.current_on_hand} → ${s.remaining_on_hand})`,
                            )
                            .join("; "),
                          severity: "danger" as const,
                        },
                      ]
                    : []),
                  ...(deleteImpact.unlinked_order_lines_count > 0
                    ? [
                        {
                          label: "Waiting Customer Orders",
                          count: `${deleteImpact.unlinked_order_lines_count} lines`,
                          detail: "Order demand lines will be unlinked from this voucher",
                          severity: "warning" as const,
                        },
                      ]
                    : []),
                ]
              : []
          }
          blockingMessage={
            deleteImpact?.can_delete === false
              ? deleteImpact.blocking_reasons.join("\n")
              : null
          }
          expectedMatch={voucher.voucher_no}
          typeInstruction={`To confirm permanent deletion, please type "${voucher.voucher_no}" below:`}
          confirmLabel="Permanently delete voucher"
          loading={isFetchingImpact || isDeletingVoucher}
          onConfirm={handleConfirmDeleteVoucher}
          onCancel={() => setIsDeleteModalOpen(false)}
        />
      )}

      <ProductPhotoViewerModal
        isOpen={photosModalOpen}
        onClose={() => setPhotosModalOpen(false)}
        stockCode={liveVoucher.voucher_no}
        description="Voucher photos · Supplier slips & customer references"
        photos={[...(liveVoucher.photo_urls ?? [])].reverse().map((raw, i) => ({
          id: `${raw}-${i}`,
          url: getProductImageUrl(raw) ?? raw,
          rawUrl: raw,
          isCover: i === 0,
        }))}
        onAddPhotos={async (files) => {
          let latest: SupplierVoucherWire | null = null;
          for (const file of files) {
            latest = await uploadVoucherPhoto(session, liveVoucher.voucher_id, file);
          }
          if (latest) {
            const detailKey = voucherId
              ? [...WHOLESALE_QUERY_KEYS.vouchers, "detail", voucherId]
              : [...WHOLESALE_QUERY_KEYS.vouchers, "lookup", voucherNo ?? ""];
            queryClient.setQueryData<SupplierVoucher[]>(detailKey, [latest]);
          }
          await invalidateWholesaleVouchers(queryClient);
        }}
        onDeletePhoto={async (_idx, photo) => {
          if (!photo.rawUrl) return;
          const updated = await deleteVoucherPhoto(
            session,
            liveVoucher.voucher_id,
            photo.rawUrl,
          );
          const detailKey = voucherId
            ? [...WHOLESALE_QUERY_KEYS.vouchers, "detail", voucherId]
            : [...WHOLESALE_QUERY_KEYS.vouchers, "lookup", voucherNo ?? ""];
          queryClient.setQueryData<SupplierVoucher[]>(detailKey, [updated]);
          await invalidateWholesaleVouchers(queryClient);
        }}
        onSetCoverPhoto={async (_idx, photo) => {
          if (!photo.rawUrl) return;
          const updated = await setVoucherCoverPhoto(
            session,
            liveVoucher.voucher_id,
            photo.rawUrl,
          );
          const detailKey = voucherId
            ? [...WHOLESALE_QUERY_KEYS.vouchers, "detail", voucherId]
            : [...WHOLESALE_QUERY_KEYS.vouchers, "lookup", voucherNo ?? ""];
          queryClient.setQueryData<SupplierVoucher[]>(detailKey, [updated]);
          await invalidateWholesaleVouchers(queryClient);
        }}
      />
    </div>
  );
}
