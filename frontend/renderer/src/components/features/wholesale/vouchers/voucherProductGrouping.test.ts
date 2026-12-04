import { describe, expect, it } from "vitest";
import {
  expandGroupedProductRows,
  groupVoucherLinesByProduct,
} from "./voucherProductGrouping";
import { type SupplierVoucherLine } from "./supplierVouchers";

function makeLine(
  overrides: Partial<SupplierVoucherLine> = {},
): SupplierVoucherLine {
  return {
    voucher_line_id: "l1",
    stock_code: "SHOE-01",
    display_stock_code: "SHOE-01",
    description: "Classic Sandal",
    product_group: "woman",
    color_breakdown: "black1s",
    unit: "set",
    quantity_pairs: 6,
    received_quantity_pairs: 0,
    lost_quantity_pairs: 0,
    buying_price: 10000,
    currency_code: "MMK",
    original_buying_price: null,
    exchange_rate: null,
    customer_name: "",
    selling_currency_code: "MMK",
    selling_price: 0,
    original_selling_price: null,
    selling_exchange_rate: null,
    delivered_quantity_pairs: 0,
    color_override: false,
    ...overrides,
  };
}

describe("voucherProductGrouping", () => {
  it("groups multi-customer lines for the same stock_code into 1 product row and expands back", () => {
    const input: SupplierVoucherLine[] = [
      makeLine({
        voucher_line_id: "l1",
        color_breakdown: "black1s",
        quantity_pairs: 6,
        customer_name: "Staff D",
        selling_price: 15000,
        delivered_quantity_pairs: 6,
      }),
      makeLine({
        voucher_line_id: "l2",
        color_breakdown: "white2s",
        quantity_pairs: 12,
        customer_name: "Ko Aung",
        selling_price: 16000,
      }),
      makeLine({
        voucher_line_id: "l3",
        color_breakdown: "black1s",
        quantity_pairs: 6,
        customer_name: "",
      }),
    ];

    const grouped = groupVoucherLinesByProduct(input);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].baseLine.quantity_pairs).toBe(24);
    expect(grouped[0].allocations).toHaveLength(2);

    const expanded = expandGroupedProductRows(grouped);
    expect(expanded).toHaveLength(3);
    expect(expanded[0].customer_name).toBe("Staff D");
    expect(expanded[0].delivered_quantity_pairs).toBe(6);
    expect(expanded[1].customer_name).toBe("Ko Aung");
    expect(expanded[2].customer_name).toBe("");
    expect(expanded[2].quantity_pairs).toBe(6);
  });

  it("preserves a single assigned customer and selling price even before colors are entered", () => {
    const emptyLine = makeLine({
      voucher_line_id: "vl-new-1",
      color_breakdown: "",
      quantity_pairs: 0,
      customer_name: "",
      selling_price: 0,
    });
    const grouped = groupVoucherLinesByProduct([emptyLine]);
    const updated = expandGroupedProductRows([
      {
        ...grouped[0],
        allocations: [
          {
            customer_name: "KKH",
            color_breakdown: "",
            selling_currency_code: "MMK",
            selling_price: 12000,
            original_selling_price: null,
            selling_exchange_rate: null,
            delivered_quantity_pairs: 0,
            color_override: false,
          },
        ],
      },
    ]);
    expect(updated).toHaveLength(1);
    expect(updated[0].customer_name).toBe("KKH");
    expect(updated[0].selling_price).toBe(12000);
  });
});
