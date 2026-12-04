import { describe, expect, it } from "vitest";
import {
  buildCustomerDateOrders,
  buildWarehouseStockByCode,
  buildWarehouseStockColorPool,
  computeCustomerLedger,
  computeCustomerOverview,
  customerDeliverableLines,
} from "./customerDateOrders";
import { type StockRecord } from "../inventory/stock";
import { type SupplierVoucher } from "../vouchers/supplierVouchers";
import { orderAmount, orderBalance } from "../orders/customerOrders";
import { type VoucherDelivery } from "../vouchers/supplierVouchersApi";

function makeVoucher(overrides: Partial<SupplierVoucher>): SupplierVoucher {
  return {
    voucher_id: "v-1",
    voucher_no: "SV-001",
    supplier_name: "Supplier Alpha",
    voucher_date: "2026-11-25",
    carrier_name: "",
    total_packages: 1,
    total_quantity_pairs: 12,
    received_quantity_pairs: 12,
    lines: [],
    payment: { account_id: "pa-1", payments: [] },
    costs: [],
    status: "open",
    ...overrides,
  };
}

describe("buildCustomerDateOrders & holistic customer metrics", () => {
  it("merges multiple vouchers on the same date and assigns 5-tier Date Card statuses", () => {
    const v1 = makeVoucher({
      voucher_id: "v-1",
      voucher_no: "SV-001",
      supplier_name: "Supplier Alpha",
      voucher_date: "2026-11-25",
      lines: [
        {
          voucher_line_id: "vl-1",
          stock_code: "A100",
          description: "Shoe A",
          product_group: "man",
          color_breakdown: "black2s",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          quantity_pairs: 12,
          buying_price: 10000,
          selling_price: 15000,
          customer_id: "c-1",
          customer_name: "Staff D",
          received_quantity_pairs: 0,
          delivered_quantity_pairs: 0,
        },
      ],
    });

    const v2 = makeVoucher({
      voucher_id: "v-2",
      voucher_no: "SV-002",
      supplier_name: "Supplier Beta",
      voucher_date: "2026-11-25",
      lines: [
        {
          voucher_line_id: "vl-2",
          stock_code: "B200",
          description: "Shoe B",
          product_group: "man",
          color_breakdown: "red1s",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          quantity_pairs: 6,
          buying_price: 12000,
          selling_price: 18000,
          customer_id: "c-1",
          customer_name: "Staff D",
          received_quantity_pairs: 0,
          delivered_quantity_pairs: 0,
        },
      ],
    });

    // Only A100 has stock -> delivered = 0, ready = 12 < 18 -> partly_ready
    const partialPool = new Map([["a100", 12]]);
    const groupedPartial = buildCustomerDateOrders(
      [v1, v2],
      new Map([["ma hla", "c-1"]]),
      partialPool,
    );
    const partialOrders = groupedPartial.get("id:c-1") ?? [];
    expect(partialOrders).toHaveLength(1);
    expect(partialOrders[0].order_status).toBe("partly_ready");
    expect(partialOrders[0].ready_to_deliver_pairs).toBe(12);

    // Both A100 and B200 have full stock -> ready_to_deliver
    const fullPool = new Map([
      ["a100", 12],
      ["b200", 6],
    ]);
    const groupedFull = buildCustomerDateOrders(
      [v1, v2],
      new Map([["ma hla", "c-1"]]),
      fullPool,
    );
    const fullOrder = (groupedFull.get("id:c-1") ?? [])[0];
    expect(fullOrder.lines).toHaveLength(2);
    expect(fullOrder.source_vouchers).toHaveLength(2);
    expect(fullOrder.total_quantity_pairs).toBe(18);
    expect(fullOrder.order_status).toBe("ready_to_deliver");
    // 12 * 15,000 + 6 * 18,000 = 288,000
    expect(orderAmount(fullOrder)).toBe(288000);
    expect(orderBalance(fullOrder)).toBe(288000);

    const ledger = computeCustomerLedger([fullOrder], [
      {
        payment_id: "cp-1",
        direction: "customer",
        customer_name: "Staff D",
        paid_on: "2026-11-25",
        amount: 300000,
        note: "Advance lump sum",
      },
    ]);
    expect(ledger.totalOrdered).toBe(288000);
    expect(ledger.totalCollected).toBe(300000);
    expect(ledger.balanceDue).toBe(-12000);
  });

  it("computes Ready to deliver per color & deduplicates shared stock across customer dates", () => {
    // Customer A needs Nike-A across two dates: Nov 20 (5 sets) & Nov 22 (5 sets) -> 10 sets total
    // Also needs X500: Black 3s + White 2s (30 pairs), warehouse has Black 2s + White 3s -> matches 4 sets (24 pairs), NOT 5!
    // Also needs Y600: Black 3s + White 2s, warehouse only has Blue 5s -> 0 ready (waiting_for_stock)!
    const vNov20 = makeVoucher({
      voucher_id: "v-1",
      voucher_no: "SV-001",
      voucher_date: "2026-11-20",
      lines: [
        {
          voucher_line_id: "vl-1",
          stock_code: "NIKE-A",
          description: "Nike A",
          product_group: "man",
          color_breakdown: "black5s",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          quantity_pairs: 30,
          buying_price: 10000,
          selling_price: 15000,
          customer_id: "c-1",
          customer_name: "Customer A",
          delivered_quantity_pairs: 0,
        },
        {
          voucher_line_id: "vl-2",
          stock_code: "X500",
          description: "Shoe X",
          product_group: "man",
          color_breakdown: "black3s,white2s",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          quantity_pairs: 30,
          buying_price: 10000,
          selling_price: 15000,
          customer_id: "c-1",
          customer_name: "Customer A",
          delivered_quantity_pairs: 0,
        },
      ],
    });
    const vNov22 = makeVoucher({
      voucher_id: "v-2",
      voucher_no: "SV-002",
      voucher_date: "2026-11-22",
      lines: [
        {
          voucher_line_id: "vl-3",
          stock_code: "NIKE-A",
          description: "Nike A",
          product_group: "man",
          color_breakdown: "black5s",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          quantity_pairs: 30,
          buying_price: 10000,
          selling_price: 15000,
          customer_id: "c-1",
          customer_name: "Customer A",
          delivered_quantity_pairs: 0,
        },
      ],
    });
    const vNov23 = makeVoucher({
      voucher_id: "v-3",
      voucher_no: "SV-003",
      voucher_date: "2026-11-23",
      lines: [
        {
          voucher_line_id: "vl-4",
          stock_code: "Y600",
          description: "Shoe Y",
          product_group: "man",
          color_breakdown: "black3s,white2s",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          quantity_pairs: 30,
          buying_price: 10000,
          selling_price: 15000,
          customer_id: "c-1",
          customer_name: "Customer A",
          delivered_quantity_pairs: 0,
        },
      ],
    });

    const records: StockRecord[] = [
      {
        stock_code: "NIKE-A",
        description: "Nike A",
        product_group: "man",
        on_hand_pairs: 48,
        warehouse_pairs: 48,
        allocated_pairs: 0,
        available_pairs: 48,
        at_supplier_pairs: 0,
        in_transit_pairs: 0,
        incoming_pairs: 0,
        customer_ordered_pairs: 60,
        owed_to_customers_pairs: 60,
        delivered_pairs: 0,
        lost_pairs: 0,
        colors: "black8s",
        color_quantities_pairs: { black: 48 },
        locations: [
          {
            location: "Main WH",
            on_hand_pairs: 48,
            warehouse_pairs: 48,
            is_warehouse: true,
            colors: "black8s",
            last_moved_on: "2026-11-23",
          },
        ],
        sources: [],
        voucher_nos: [],
        shipment_nos: [],
        order_nos: [],
        receiving_nos: [],
        status: "in_stock",
        last_activity_on: null,
        has_receiving_history: true,
      },
      {
        stock_code: "X500",
        description: "Shoe X",
        product_group: "man",
        on_hand_pairs: 30,
        warehouse_pairs: 30,
        allocated_pairs: 0,
        available_pairs: 30,
        at_supplier_pairs: 0,
        in_transit_pairs: 0,
        incoming_pairs: 0,
        customer_ordered_pairs: 30,
        owed_to_customers_pairs: 30,
        delivered_pairs: 0,
        lost_pairs: 0,
        colors: "black2s,white3s",
        color_quantities_pairs: { black: 12, white: 18 },
        locations: [
          {
            location: "Main WH",
            on_hand_pairs: 30,
            warehouse_pairs: 30,
            is_warehouse: true,
            colors: "black2s,white3s",
            last_moved_on: "2026-11-23",
          },
        ],
        sources: [],
        voucher_nos: [],
        shipment_nos: [],
        order_nos: [],
        receiving_nos: [],
        status: "in_stock",
        last_activity_on: null,
        has_receiving_history: true,
      },
      {
        stock_code: "Y600",
        description: "Shoe Y",
        product_group: "man",
        on_hand_pairs: 30,
        warehouse_pairs: 30,
        allocated_pairs: 0,
        available_pairs: 30,
        at_supplier_pairs: 0,
        in_transit_pairs: 0,
        incoming_pairs: 0,
        customer_ordered_pairs: 30,
        owed_to_customers_pairs: 30,
        delivered_pairs: 0,
        lost_pairs: 0,
        colors: "blue5s",
        color_quantities_pairs: { blue: 30 },
        locations: [
          {
            location: "Main WH",
            on_hand_pairs: 30,
            warehouse_pairs: 30,
            is_warehouse: true,
            colors: "blue5s",
            last_moved_on: "2026-11-23",
          },
        ],
        sources: [],
        voucher_nos: [],
        shipment_nos: [],
        order_nos: [],
        receiving_nos: [],
        status: "in_stock",
        last_activity_on: null,
        has_receiving_history: true,
      },
    ];

    const whPairs = buildWarehouseStockByCode(records);
    const whColors = buildWarehouseStockColorPool(records);
    const grouped = buildCustomerDateOrders(
      [vNov20, vNov22, vNov23],
      new Map([["customer a", "c-1"]]),
      whPairs,
      whColors,
    );
    const dateOrders = grouped.get("id:c-1") ?? [];
    expect(dateOrders).toHaveLength(3);

    const byDate = new Map(dateOrders.map((o) => [o.order_date, o]));
    // Nov 20 needs NIKE-A (5s) + X500 (black3s,white2s = 5s) -> NIKE-A (5s) + X500 (4s matched) = 9/10 -> partly_ready
    expect(byDate.get("2026-11-20")?.order_status).toBe("partly_ready");
    // Nov 22 needs NIKE-A (5s), WH has 8s -> ready_to_deliver
    expect(byDate.get("2026-11-22")?.order_status).toBe("ready_to_deliver");
    // Nov 23 needs Y600 (black3s,white2s), WH only has blue5s -> waiting_for_stock (not ready!)
    expect(byDate.get("2026-11-23")?.order_status).toBe("waiting_for_stock");

    // Spot sale adds once; customer_linked delivery does NOT double charge!
    const deliveries: VoucherDelivery[] = [
      {
        movement_id: "m-1",
        voucher_line_id: null,
        stock_source_type: "unassigned_spot",
        stock_code: "Z900",
        location: "Main WH",
        delivered_on: "2026-11-24",
        color_breakdown: "red2s",
        unit: "set",
        selling_price: 20000,
        quantity_pairs: 12,
        customer_name: "Customer A",
        note: "",
      },
      {
        movement_id: "m-2",
        voucher_line_id: "vl-1",
        stock_source_type: "customer_linked",
        stock_code: "NIKE-A",
        location: "Main WH",
        delivered_on: "2026-11-24",
        color_breakdown: "black1s",
        unit: "set",
        selling_price: 15000,
        quantity_pairs: 6,
        customer_name: "Customer A",
        note: "",
      },
    ];

    const overview = computeCustomerOverview(
      dateOrders,
      whPairs,
      whColors,
      [],
      deliveries,
    );
    // Total needs = 30+30+30+30 = 120 pairs (20 sets)
    expect(overview.totalNeedsPairs).toBe(120);
    // Warehouse stock deduplicated across NIKE-A (48) + X500 (30) + Y600 (30) = 108 pairs (NOT 48*2 + 30 + 30)
    expect(overview.warehouseStockPairs).toBe(108);
    // Ready = NIKE-A (min(60, 48) = 48) + X500 (black min(18,12)=12 + white min(12,18)=12 = 24) + Y600 (0) = 72 pairs (12 sets)
    expect(overview.readyToDeliverPairs).toBe(72);
    // Total amount = 120 * 15,000 (voucher lines) + 12 * 20,000 (unassigned_spot ONLY) = 1,800,000 + 240,000 = 2,040,000
    expect(overview.totalAmount).toBe(2040000);

    // Today shares the same warehouse across customers in its ready queue.
    const remainingStock = new Map(whPairs);
    const queueColors = buildWarehouseStockColorPool(records);
    const first = computeCustomerOverview(dateOrders, remainingStock, queueColors, [], [], undefined, true);
    const next = computeCustomerOverview(dateOrders, remainingStock, queueColors, [], [], undefined, true);
    expect(first.readyToDeliverPairs).toBe(72);
    // The remaining six white pairs on X500 are still usable by the next customer.
    expect(next.readyToDeliverPairs).toBe(6);
    expect(computeCustomerOverview(dateOrders, remainingStock, queueColors, [], [], undefined, true).readyToDeliverPairs).toBe(0);
    expect(overview.totalAmount).toBe(2040000);
  });

  it("collects deliverable lines across all vouchers and supports date filtering", () => {
    const v1 = makeVoucher({
      voucher_id: "v-1",
      voucher_no: "SV-001",
      voucher_date: "2026-11-20",
      lines: [
        {
          voucher_line_id: "vl-1",
          stock_code: "A100",
          description: "Shoe A",
          product_group: "man",
          color_breakdown: "black2s",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          quantity_pairs: 12,
          buying_price: 10000,
          customer_name: "Staff D",
          delivered_quantity_pairs: 12,
        },
      ],
    });
    const v2 = makeVoucher({
      voucher_id: "v-2",
      voucher_no: "SV-002",
      voucher_date: "2026-11-25",
      lines: [
        {
          voucher_line_id: "vl-2",
          stock_code: "B200",
          description: "Shoe B",
          product_group: "man",
          color_breakdown: "red1s",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          quantity_pairs: 6,
          buying_price: 12000,
          customer_name: "Staff D",
          delivered_quantity_pairs: 0,
        },
      ],
    });
    expect(customerDeliverableLines([v1, v2], "Staff D")).toHaveLength(1);
    expect(customerDeliverableLines([v1, v2], "Staff D", "2026-11-20")).toHaveLength(0);
    expect(customerDeliverableLines([v1, v2], "Staff D", "2026-11-25")).toHaveLength(1);
  });
});
