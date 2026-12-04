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
import { type VoucherReceivingSummary } from "./supplierVouchersApi";

const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings/items/:itemId/eligible-vouchers`, () => HttpResponse.json({ voucher_ids: ["v-1", "v-2"] })),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/supplier-vouchers`, () =>
    HttpResponse.json([
      {
        voucher_id: "v-1",
        voucher_no: "VCH-261128-0001",
        supplier_name: "Supplier A",
        voucher_date: "2026-11-20",
        carrier_name: "",
        total_packages: 0,
        receiving_gate: "Mandalay Gate",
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
      gates: [{ gate: "Mandalay Gate", received_pairs: 9, waiting_pairs: 3 }],
      warehouses: [{ location: "Main Warehouse", quantity_pairs: 6 }],
      sources: [
        {
          allocation_id: "alloc-1",
          receiving_id: "rec-1",
          receiving_no: "RCV-261128-0001",
          package_id: "pkg-1",
          package_no: 1,
          item_id: "item-1",
          gate: "Mandalay Gate",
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
      gate: "Mandalay Gate",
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
  it("renders flat Ordered vs Received comparison with clickable From deep-link and user-friendly Reassign modal", async () => {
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
    expect(screen.getByRole("button", { name: "Expand A1001" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText("RCV-261128-0001")).not.toBeInTheDocument();
    expect(screen.queryByText("Auto-FIFO")).not.toBeInTheDocument();

    expect(screen.getByRole("columnheader", { name: "Received date" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Allocated to this voucher" })).toBeInTheDocument();
    const fromButton = screen.getByRole("button", {
      name: /Open package 1 at Mandalay Gate on 28 Nov 2026/i,
    });
    await user.click(fromButton);
    expect(onOpenStandaloneReceiving).toHaveBeenCalledWith({
      gate: "Mandalay Gate",
      date: "2026-11-28",
      packageNo: 1,
    });

    await user.click(screen.getByRole("button", { name: "Correct allocation · Pkg #1" }));
    expect(screen.getByRole("heading", { name: "Correct allocation" })).toBeInTheDocument();
    expect(screen.getByLabelText("Reason")).toBeInTheDocument();
  });
  it("sends a partial color correction with its reason", async () => {
    let sent: unknown;
    let vouchersLoaded = false;
    let eligibleLoaded = false;
    server.use(
      http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings/items/:itemId/eligible-vouchers`, () => {
        eligibleLoaded = true;
        return HttpResponse.json({ voucher_ids: ["v-1", "v-2"] });
      }),
      http.get(`${TEST_API_BASE_URL}/api/wholesale/supplier-vouchers`, () => { vouchersLoaded = true; return HttpResponse.json([
        { voucher_id: "v-2", voucher_no: "VCH-2", supplier_name: "Supplier A", lines: [{ stock_code: "A1001" }] },
        { voucher_id: "v-3", voucher_no: "VCH-3", supplier_name: "Supplier A", lines: [{ stock_code: "A1001" }] },
      ]); }),
      http.post(`${TEST_API_BASE_URL}/api/wholesale/receivings/items/item-1/allocation-corrections`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ ok: true });
      }),
    );
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><VoucherReceivingTable session={TEST_SESSION} summary={SUMMARY} loading={false} /></ToastContext.Provider></QueryClientProvider>);
    await user.click(screen.getByRole("button", { name: "Expand A1001" }));
    await user.click(screen.getByRole("button", { name: "Correct allocation · Pkg #1" }));
    await vi.waitFor(() => { expect(vouchersLoaded && eligibleLoaded).toBe(true); expect(screen.getByLabelText("Move to voucher")).toBeEnabled(); });
    await user.click(screen.getByLabelText("Move to voucher"));
    expect(await screen.findByRole("option", { name: /VCH-2/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /VCH-3/ })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Move to voucher"), "VCH-2");
    await user.click(await screen.findByRole("option", { name: /VCH-2/ }));
    await user.click(screen.getByRole("button", { name: "Black" }));
    await user.selectOptions(screen.getByLabelText("black quantity unit"), "pair");
    await user.clear(screen.getByLabelText("black quantity"));
    await user.type(screen.getByLabelText("black quantity"), "3");
    await user.type(screen.getByLabelText("Reason"), "Supplier confirmed");
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    await vi.waitFor(() => expect(sent).toEqual({ source_allocation_id: "alloc-1", target_voucher_id: "v-2", colors: { black: 3 }, reason: "Supplier confirmed" }));
  });

  it("groups customer lines by product and totals their colors and receiving sources", async () => {
    const first = SUMMARY.lines[0];
    const second = { ...first, voucher_line_id: "vl-2", ordered_pairs: 18, ordered_color_breakdown: "blue2s,brown1s", received_pairs: 6, received_color_breakdown: "blue1s", remaining_pairs: 12, sources: [{ ...first.sources[0], allocation_id: "alloc-2", quantity_pairs: 6, color_breakdown: "blue1s" }] };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><VoucherReceivingTable session={TEST_SESSION} summary={{ ...SUMMARY, lines: [first, second] }} loading={false} /></ToastContext.Provider></QueryClientProvider>);
    expect(screen.getAllByRole("button", { name: "Expand A1001" })).toHaveLength(1);
    expect(screen.getByText("5 sets (30 pairs)")).toBeInTheDocument();
    expect(screen.getByText("2 sets 3 pairs (15 pairs)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Expand A1001" }));
    expect(screen.getAllByRole("button", { name: "Correct allocation · Pkg #1" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Correct allocation · Pkg #1" }));
    expect(screen.getByLabelText("Allocation to adjust")).toHaveValue("0");
    expect(screen.getByRole("option", { name: /blue.*1 set.*allocation 2/i })).toBeInTheDocument();
  });

  it("keeps different packages separate even when their displayed numbers match", async () => {
    const first = SUMMARY.lines[0];
    const secondSource = { ...first.sources[0], allocation_id: "alloc-other", receiving_id: "rec-other", package_id: "pkg-other", item_id: "item-other" };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><VoucherReceivingTable session={TEST_SESSION} summary={{ ...SUMMARY, lines: [{ ...first, sources: [...first.sources, secondSource] }] }} loading={false} /></ToastContext.Provider></QueryClientProvider>);
    await user.click(screen.getByRole("button", { name: "Expand A1001" }));
    expect(screen.getAllByRole("button", { name: "Correct allocation · Pkg #1" })).toHaveLength(2);
  });

});
