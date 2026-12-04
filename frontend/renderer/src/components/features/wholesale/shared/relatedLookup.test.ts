import { describe, expect, it } from "vitest";
import { ordersForVoucher, vouchersForOrder } from "./relatedLookup";
import type { CustomerOrder } from "../orders/customerOrders";
import type { SupplierVoucher } from "../vouchers/supplierVouchers";

function makeOrder(
  partial: Partial<CustomerOrder> & { order_id: string; order_no: string },
): CustomerOrder {
  return {
    customer_name: "Customer A",
    customer_phone: "0912345678",
    customer_address: "Metro City",
    order_date: "2026-11-04",
    order_status: "waiting_for_stock",
    total_quantity_pairs: 10,
    delivered_quantity_pairs: 0,
    lines: [],
    payment: { account_id: "acc-1", payments: [] },
    ...partial,
  };
}

function makeVoucher(
  partial: Partial<SupplierVoucher> & {
    voucher_id: string;
    voucher_no: string;
  },
): SupplierVoucher {
  return {
    supplier_name: "Supplier X",
    voucher_date: "2026-11-04",
    total_packages: 1,
    carrier_name: "Cargo A",
    total_quantity_pairs: 10,
    received_quantity_pairs: 0,
    payment: { account_id: "acc-2", payments: [] },
    lines: [],
    ...partial,
  };
}

describe("ordersForVoucher", () => {
  it("returns linked orders aggregated by order_id", () => {
    const voucher = makeVoucher({
      voucher_id: "v-1",
      voucher_no: "VCH-001",
      lines: [
        {
          voucher_line_id: "vl-1",
          stock_code: "SHOES-A",
          description: "Shoes A",
          product_group: "man",
          color_breakdown: "black10",
          unit: "pair",
          quantity_pairs: 10,
          buying_price: 10000,
          for_orders: [
            {
              order_line_id: "ol-1",
              order_id: "o-1",
              order_no: "ORD-001",
              customer_name: "Ko Min",
              quantity_pairs: 6,
            },
            {
              order_line_id: "ol-2",
              order_id: "o-2",
              order_no: "ORD-002",
              customer_name: "Daw Nu",
              quantity_pairs: 4,
            },
          ],
        },
      ],
    });

    const orders = [
      makeOrder({
        order_id: "o-1",
        order_no: "ORD-001",
        customer_name: "Ko Min",
        lines: [
          {
            order_line_id: "ol-1",
            supplier_name: "Supplier X",
            stock_code: "SHOES-A",
            description: "Shoes A",
            product_group: "man",
            color_breakdown: "black6",
            unit: "pair",
            quantity_pairs: 6,
            delivered_quantity_pairs: 0,
            selling_price: 15000,
          },
        ],
      }),
      makeOrder({
        order_id: "o-2",
        order_no: "ORD-002",
        customer_name: "Daw Nu",
        lines: [
          {
            order_line_id: "ol-2",
            supplier_name: "Supplier X",
            stock_code: "SHOES-A",
            description: "Shoes A",
            product_group: "man",
            color_breakdown: "black4",
            unit: "pair",
            quantity_pairs: 4,
            delivered_quantity_pairs: 0,
            selling_price: 15000,
          },
        ],
      }),
    ];

    const result = ordersForVoucher(voucher, orders);
    expect(result.linked).toHaveLength(2);
    expect(result.linked[0].reference).toBe("ORD-001");
    expect(result.linked[0].party).toBe("Ko Min");
    expect(result.linked[0].pairs).toBe(6);
    expect(result.linked[1].reference).toBe("ORD-002");
    expect(result.linked[1].party).toBe("Daw Nu");
    expect(result.linked[1].pairs).toBe(4);
  });

  it("aggregates multiple voucher lines linked to the same customer order", () => {
    const voucher = makeVoucher({
      voucher_id: "v-1",
      voucher_no: "VCH-001",
      lines: [
        {
          voucher_line_id: "vl-1",
          stock_code: "SHOES-A",
          description: "Shoes A",
          product_group: "man",
          color_breakdown: "black10",
          unit: "pair",
          quantity_pairs: 10,
          buying_price: 10000,
          for_orders: [
            {
              order_line_id: "ol-1",
              order_id: "o-1",
              order_no: "ORD-001",
              customer_name: "Ko Min",
              quantity_pairs: 6,
            },
          ],
        },
        {
          voucher_line_id: "vl-2",
          stock_code: "SHOES-B",
          description: "Shoes B",
          product_group: "lady",
          color_breakdown: "red10",
          unit: "pair",
          quantity_pairs: 10,
          buying_price: 12000,
          for_orders: [
            {
              order_line_id: "ol-2",
              order_id: "o-1",
              order_no: "ORD-001",
              customer_name: "Ko Min",
              quantity_pairs: 4,
            },
          ],
        },
      ],
    });

    const orders = [
      makeOrder({
        order_id: "o-1",
        order_no: "ORD-001",
        customer_name: "Ko Min",
        lines: [
          {
            order_line_id: "ol-1",
            supplier_name: "Supplier X",
            stock_code: "SHOES-A",
            description: "Shoes A",
            product_group: "man",
            color_breakdown: "black6",
            unit: "pair",
            quantity_pairs: 6,
            delivered_quantity_pairs: 0,
            selling_price: 15000,
          },
          {
            order_line_id: "ol-2",
            supplier_name: "Supplier X",
            stock_code: "SHOES-B",
            description: "Shoes B",
            product_group: "lady",
            color_breakdown: "red4",
            unit: "pair",
            quantity_pairs: 4,
            delivered_quantity_pairs: 0,
            selling_price: 18000,
          },
        ],
      }),
    ];

    const result = ordersForVoucher(voucher, orders);
    expect(result.linked).toHaveLength(1);
    expect(result.linked[0].reference).toBe("ORD-001");
    expect(result.linked[0].pairs).toBe(10);
  });

  it("finds candidate orders that need matching product when voucher has unlinked room", () => {
    const voucher = makeVoucher({
      voucher_id: "v-1",
      voucher_no: "VCH-001",
      lines: [
        {
          voucher_line_id: "vl-1",
          stock_code: "SHOES-A",
          description: "Shoes A",
          product_group: "man",
          color_breakdown: "black10",
          unit: "pair",
          quantity_pairs: 10,
          buying_price: 10000,
          for_orders: [],
        },
      ],
    });

    const orders = [
      makeOrder({
        order_id: "o-1",
        order_no: "ORD-001",
        customer_name: "Ko Min",
        lines: [
          {
            order_line_id: "ol-1",
            supplier_name: "Supplier X",
            stock_code: "SHOES-A",
            description: "Shoes A",
            product_group: "man",
            color_breakdown: "black5",
            unit: "pair",
            quantity_pairs: 5,
            delivered_quantity_pairs: 0,
            selling_price: 15000,
          },
        ],
      }),
    ];

    const result = ordersForVoucher(voucher, orders);
    expect(result.linked).toHaveLength(0);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].reference).toBe("ORD-001");
    expect(result.candidates[0].pairs).toBe(5);
  });
});

describe("vouchersForOrder", () => {
  it("returns linked vouchers aggregated by voucher_id", () => {
    const order = makeOrder({
      order_id: "o-1",
      order_no: "ORD-001",
      lines: [
        {
          order_line_id: "ol-1",
          supplier_name: "Maldini",
          stock_code: "SHOES-A",
          description: "Shoes A",
          product_group: "man",
          color_breakdown: "black10",
          unit: "pair",
          quantity_pairs: 10,
          delivered_quantity_pairs: 0,
          selling_price: 15000,
          supplied_by: [
            {
              voucher_line_id: "vl-1",
              voucher_id: "v-1",
              voucher_no: "VCH-001",
              supplier_name: "Maldini",
              quantity_pairs: 10,
            },
          ],
        },
      ],
    });

    const vouchers = [
      makeVoucher({
        voucher_id: "v-1",
        voucher_no: "VCH-001",
        supplier_name: "Maldini",
        lines: [
          {
            voucher_line_id: "vl-1",
            stock_code: "SHOES-A",
            description: "Shoes A",
            product_group: "man",
            color_breakdown: "black10",
            unit: "pair",
            quantity_pairs: 10,
            received_quantity_pairs: 0,
            buying_price: 10000,
          },
        ],
      }),
    ];

    const result = vouchersForOrder(order, vouchers);
    expect(result.linked).toHaveLength(1);
    expect(result.linked[0].reference).toBe("VCH-001");
    expect(result.linked[0].party).toBe("Maldini");
    expect(result.linked[0].pairs).toBe(10);
  });
});
