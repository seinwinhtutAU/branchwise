// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { ToastContext } from "@renderer/lib/useToast";
import {
  TEST_API_BASE_URL,
  TEST_SESSION,
} from "../../grocery/groceryTestUtils";
import { VoucherReceivingTable } from "./VoucherReceivingTable";
import { type SupplierVoucherLine } from "./supplierVouchers";
import { type VoucherReceivingSummary } from "./supplierVouchersApi";

const server = setupServer(
  http.get(
    `${TEST_API_BASE_URL}/api/wholesale/receivings/items/:itemId/eligible-vouchers`,
    () => HttpResponse.json({ voucher_ids: ["v-1", "v-2", "v-4"] }),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/supplier-vouchers`, () =>
    HttpResponse.json([
      {
        voucher_id: "v-1",
        voucher_no: "VCH-261128-0001",
        supplier_name: "Supplier A",
        voucher_date: "2026-11-20",
        carrier_name: "",
        total_packages: 0,
        receiving_gate: "North City Gate",
        note: "",
        total_quantity_pairs: 12,
        received_quantity_pairs: 9,
        lost_quantity_pairs: 0,
        remaining_quantity_pairs: 3,
        status: "partly_received",
        lines: [
          {
            voucher_line_id: "vl-1",
            stock_code: "A1001",
            description: "Classic Sandal",
            product_group: "man",
            color_breakdown: "black2s",
            unit: "set",
            quantity_pairs: 12,
            buying_price: 10000,
            currency_code: "MMK",
          },
        ],
        payment: { account_id: "v-1", payments: [] },
        subtotal_amount: 20000,
        total_amount: 20000,
        paid_amount: 0,
        balance_due: 20000,
      },
    ]),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

const SUMMARY: VoucherReceivingSummary = {
  voucher_id: "v-1",
  voucher_no: "VCH-261128-0001",
  total_ordered_pairs: 12,
  total_received_pairs: 9,
  total_lost_pairs: 0,
  total_remaining_pairs: 3,
  total_in_warehouse_pairs: 6,
  lines: [
    {
      voucher_line_id: "vl-1",
      stock_code: "A1001",
      display_stock_code: "A1001",
      description: "Classic Sandal",
      product_group: "man",
      unit: "set",
      unit_conversions: { pair: 1, set: 6, dozen: 12 },
      ordered_pairs: 12,
      ordered_color_breakdown: "black2s",
      received_pairs: 9,
      received_color_breakdown: "black1s,black3p",
      lost_pairs: 0,
      remaining_pairs: 3,
      extra_pairs: 0,
      gates: [{ gate: "North City Gate", received_pairs: 9, waiting_pairs: 3 }],
      warehouses: [{ location: "Main Warehouse", quantity_pairs: 6 }],
      sources: [
        {
          allocation_id: "alloc-1",
          receiving_id: "rec-1",
          receiving_no: "RCV-261128-0001",
          package_id: "pkg-1",
          package_no: 1,
          item_id: "item-1",
          gate: "North City Gate",
          received_on: "2026-11-28",
          supplier_name: "Supplier A",
          quantity_pairs: 9,
          item_total_pairs: 9,
          color_breakdown: "black1s,black3p",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          is_manual: false,
        },
      ],
    },
  ],
  extra_items: [],
  by_gate: [
    {
      gate: "North City Gate",
      received_pairs: 9,
      in_warehouse_pairs: 6,
      waiting_pairs: 3,
      warehouses: [
        { location: "Main Warehouse", quantity_pairs: 6, moved_on: "2026-11-28" },
      ],
    },
  ],
};

describe("VoucherReceivingTable", () => {
  it("renders Ordered vs Received comparison with package table and single merged Adjust action", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const showToast = vi.fn();
    const onOpenStandaloneReceiving = vi.fn();

    render(
      <QueryClientProvider client={qc}>
        <ToastContext.Provider value={showToast}>
          <VoucherReceivingTable
            session={TEST_SESSION}
            summary={SUMMARY}
            loading={false}
            onOpenStandaloneReceiving={onOpenStandaloneReceiving}
          />
        </ToastContext.Provider>
      </QueryClientProvider>,
    );

    expect(screen.getByText("A1001")).toBeInTheDocument();
    expect(screen.getByText("Classic Sandal")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Expand A1001" }));
    expect(screen.getByText("Short 3 pairs")).toBeInTheDocument();
    expect(screen.getByText("Main Warehouse")).toBeInTheDocument();
    expect(screen.getByText("Detail")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand A1001" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.queryByText("RCV-261128-0001")).not.toBeInTheDocument();
    expect(screen.queryByText("Auto-FIFO")).not.toBeInTheDocument();

    expect(
      screen.getByRole("columnheader", { name: "Received date" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Allocated to this voucher" }),
    ).toBeInTheDocument();
    const fromLink = screen.getByRole("link", {
      name: /Open package 1 at North City Gate on 28 Nov 2026/i,
    });
    await user.click(fromLink);
    expect(onOpenStandaloneReceiving).toHaveBeenCalledWith({
      gate: "North City Gate",
      date: "2026-11-28",
      packageNo: 1,
    });

    await user.click(
      screen.getByRole("button", { name: "Adjust allocation · A1001" }),
    );
    expect(
      screen.getByRole("heading", { name: "Correct allocation" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Reason")).toBeInTheDocument();
  });

  it("prioritizes product-matching vouchers while allowing all same-gate vouchers", async () => {
    let sent: unknown;
    let vouchersLoaded = false;
    let eligibleLoaded = false;
    server.use(
      http.get(
        `${TEST_API_BASE_URL}/api/wholesale/receivings/items/:itemId/eligible-vouchers`,
        () => {
          eligibleLoaded = true;
          return HttpResponse.json({ voucher_ids: ["v-1", "v-2", "v-4"] });
        },
      ),
      http.get(`${TEST_API_BASE_URL}/api/wholesale/supplier-vouchers`, () => {
        vouchersLoaded = true;
        return HttpResponse.json([
          {
            voucher_id: "v-4",
            voucher_no: "VCH-4",
            supplier_name: "Supplier B",
            lines: [{ stock_code: "OTHER-1" }],
          },
          {
            voucher_id: "v-2",
            voucher_no: "VCH-2",
            supplier_name: "Supplier A",
            lines: [{ stock_code: "A1001" }],
          },
          {
            voucher_id: "v-3",
            voucher_no: "VCH-3",
            supplier_name: "Supplier C",
            lines: [{ stock_code: "A1001" }],
          },
        ]);
      }),
      http.post(
        `${TEST_API_BASE_URL}/api/wholesale/receivings/items/item-1/allocation-corrections`,
        async ({ request }) => {
          sent = await request.json();
          return HttpResponse.json({ ok: true });
        },
      ),
    );
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastContext.Provider value={vi.fn()}>
          <VoucherReceivingTable
            session={TEST_SESSION}
            summary={SUMMARY}
            loading={false}
          />
        </ToastContext.Provider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Expand A1001" }));
    await user.click(
      screen.getByRole("button", { name: "Adjust allocation · A1001" }),
    );
    await vi.waitFor(() => {
      expect(vouchersLoaded && eligibleLoaded).toBe(true);
      expect(screen.getByLabelText("Move to voucher")).toBeEnabled();
    });
    await user.click(screen.getByLabelText("Move to voucher"));
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(2);
    // Related voucher (VCH-2) is shown first even though VCH-4 arrived first in API response.
    expect(options[0]).toHaveTextContent(/VCH-2/);
    expect(options[0]).toHaveTextContent(/Has product/);
    expect(options[1]).toHaveTextContent(/VCH-4/);
    expect(options[1]).toHaveTextContent(/Same gate/);
    expect(screen.queryByRole("option", { name: /VCH-3/ })).not.toBeInTheDocument();

    await user.click(options[1]);
    await user.click(screen.getByRole("button", { name: "Black" }));
    await user.selectOptions(screen.getByLabelText("black quantity unit"), "pair");
    await user.clear(screen.getByLabelText("black quantity"));
    await user.type(screen.getByLabelText("black quantity"), "3");
    await user.type(screen.getByLabelText("Reason"), "Supplier confirmed");
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    await vi.waitFor(() =>
      expect(sent).toEqual({
        source_allocation_id: "alloc-1",
        target_voucher_id: "v-4",
        colors: { black: 3 },
        reason: "Supplier confirmed",
      }),
    );
  });

  it("keeps all packages visible in the expanded table and merges Adjust into a single button", async () => {
    const first = SUMMARY.lines[0];
    const secondSource = {
      ...first.sources[0],
      allocation_id: "alloc-other",
      receiving_id: "rec-other",
      package_id: "pkg-other",
      package_no: 2,
      item_id: "item-other",
      color_breakdown: "blue1s",
      quantity_pairs: 6,
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc}>
        <ToastContext.Provider value={vi.fn()}>
          <VoucherReceivingTable
            session={TEST_SESSION}
            summary={{
              ...SUMMARY,
              lines: [{ ...first, sources: [...first.sources, secondSource] }],
            }}
            loading={false}
          />
        </ToastContext.Provider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Expand A1001" }));
    expect(screen.getByText("#1")).toBeInTheDocument();
    expect(screen.getByText("#2")).toBeInTheDocument();
    const adjustButtons = screen.getAllByRole("button", {
      name: "Adjust allocation · A1001",
    });
    expect(adjustButtons).toHaveLength(1);
    await user.click(adjustButtons[0]);
    expect(screen.getByLabelText("Allocation to adjust")).toHaveValue("0");
    expect(
      screen.getByRole("option", { name: /Pkg #2.*allocation 2/i }),
    ).toBeInTheDocument();
  });

  it("shows remaining arrivals and customer allocations matching Items & customers style", () => {
    const first = SUMMARY.lines[0];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastContext.Provider value={vi.fn()}>
          <VoucherReceivingTable
            session={TEST_SESSION}
            summary={SUMMARY}
            loading={false}
            voucherLines={
              [
                { stock_code: first.stock_code, customer_name: "Yu", quantity_pairs: 6 },
                { stock_code: first.stock_code, customer_name: "", quantity_pairs: 12 },
              ] as SupplierVoucherLine[]
            }
          />
        </ToastContext.Provider>
      </QueryClientProvider>,
    );
    expect(
      screen.getByRole("columnheader", { name: "Remaining to receive" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Customer" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Yu")).toBeInTheDocument();
    expect(screen.getByText("1 set")).toBeInTheDocument();
    expect(screen.getByText("ATS")).toBeInTheDocument();
    expect(screen.getByText("2 sets")).toBeInTheDocument();
  });

  it("shows ATS with quantity when product has only company stock lines", () => {
    const first = SUMMARY.lines[0];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastContext.Provider value={vi.fn()}>
          <VoucherReceivingTable
            session={TEST_SESSION}
            summary={SUMMARY}
            loading={false}
            voucherLines={
              [
                { stock_code: first.stock_code, customer_name: "", quantity_pairs: 24 },
              ] as SupplierVoucherLine[]
            }
          />
        </ToastContext.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getByText("ATS")).toBeInTheDocument();
    expect(screen.getByText("4 sets")).toBeInTheDocument();
  });

  it("shows extra label when received exceeds ordered and totals columns without offsetting shortages", () => {
    const first = SUMMARY.lines[0];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastContext.Provider value={vi.fn()}>
          <VoucherReceivingTable
            session={TEST_SESSION}
            summary={{
              ...SUMMARY,
              lines: [
                {
                  ...first,
                  stock_code: "PRODUCT-A",
                  ordered_pairs: 120,
                  received_pairs: 150,
                  received_color_breakdown: "black25s",
                  remaining_pairs: 0,
                  extra_pairs: 30,
                },
                {
                  ...first,
                  voucher_line_id: "other",
                  stock_code: "PRODUCT-B",
                  ordered_pairs: 60,
                  received_pairs: 30,
                  received_color_breakdown: "black5s",
                  remaining_pairs: 30,
                  extra_pairs: 0,
                },
              ],
            }}
            loading={false}
          />
        </ToastContext.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getByText("Extra: 5 sets")).toBeInTheDocument();
    const totals = screen.getByRole("row", { name: "Receiving totals" });
    expect(totals).toHaveTextContent(
      "30 sets (180 pairs)30 sets (180 pairs)5 sets (30 pairs)",
    );
  });
});
