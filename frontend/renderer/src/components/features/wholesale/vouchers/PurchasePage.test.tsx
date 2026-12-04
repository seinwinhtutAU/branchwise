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
import { PurchasePage } from "./PurchasePage";

let currentGate = "Gate A";
let gateUpdatePayload: unknown = null;

const voucherFixture = () => ({
  voucher_id: "v-1",
  version_id: 1,
  voucher_no: "VCH-261129-0001",
  supplier_id: "sup-1",
  supplier_name: "Supplier A",
  voucher_date: "2026-11-29",
  carrier_name: "Carrier A",
  total_packages: 1,
  receiving_gate: currentGate,
  note: "",
  total_quantity_pairs: 12,
  received_quantity_pairs: 12,
  lost_quantity_pairs: 0,
  remaining_quantity_pairs: 0,
  status: "received",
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
      exchange_rate: 1,
      line_total_kyat: 20000,
      total_cost_kyat: 20000,
      selling_price: 15000,
      note: "",
      unit_conversions: { set: 6, dozen: 12, carton: 24 },
      supply_links: [],
    },
  ],
  payment: {
    status: "unpaid",
    paid_amount: 0,
    balance: 20000,
    payments: [],
  },
  costs: [],
});

const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/wholesale/settings`, () =>
    HttpResponse.json({ today_exchange_rates: { THB: 100 } }),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/places`, () =>
    HttpResponse.json([
      { place_id: "p-1", name: "Gate A", active: true },
      { place_id: "p-2", name: "Gate B", active: true },
    ]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/suppliers`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/products`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/customers`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/colors`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/product-groups`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/receiving-gates`, () =>
    HttpResponse.json([
      { receiving_gate_id: "g-1", name: "Gate A", active: true },
      { receiving_gate_id: "g-2", name: "Gate B", active: true },
    ]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/destinations`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/supplier-vouchers/v-1`, () =>
    HttpResponse.json(voucherFixture()),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/supplier-vouchers`, () =>
    HttpResponse.json([voucherFixture()]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/shipments`, () =>
    HttpResponse.json([
      {
        shipment_id: "shp-1",
        shipment_no: "SHP-261129-0001",
        voucher_no: "VCH-261129-0001",
        supplier_name: "Supplier A",
        carrier_name: "Carrier A",
        sent_on: "2026-11-29",
        total_packages: 1,
        total_quantity_pairs: 12,
        stops: [
          {
            stop_id: "stop-1",
            key: "gate-a",
            parent_key: null,
            stop_name: currentGate,
            is_gate: true,
            arrived_on: "2026-11-29",
            arrived_packages: 1,
            transport_fee: 0,
            fee_currency: "MMK",
          },
        ],
      },
    ]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings`, () =>
    HttpResponse.json([
      {
        receiving_id: "rec-1",
        receiving_no: "RCV-261129-0001",
        shipment_id: "shp-1",
        stop_id: "stop-1",
        voucher_no: "VCH-261129-0001",
        supplier_name: "Supplier A",
        received_on: "2026-11-29",
        gate: currentGate,
        total_packages: 1,
        total_quantity_pairs: 12,
        counted_pairs: 12,
        packages: [],
        costs: [],
      },
    ]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/supplier-vouchers/v-1/receiving-summary`, () =>
    HttpResponse.json({
      voucher_id: "v-1",
      voucher_no: "VCH-261129-0001",
      total_ordered_pairs: 12,
      total_received_pairs: 12,
      total_lost_pairs: 0,
      total_remaining_pairs: 0,
      by_gate: [
        {
          gate: currentGate,
          received_pairs: 12,
          moved_pairs: 0,
          waiting_pairs: 12,
          warehouses: [],
        },
      ],
      lines: [
        {
          voucher_line_id: "vl-1",
          stock_code: "A1001",
          description: "Classic Sandal",
          product_group: "man",
          unit: "set",
          unit_conversions: { set: 6, dozen: 12, carton: 24 },
          ordered_pairs: 12,
          ordered_color_breakdown: "black2s",
          received_pairs: 12,
          received_color_breakdown: "black2s",
          lost_pairs: 0,
          remaining_pairs: 0,
          gates: [
            {
              gate: currentGate,
              received_pairs: 12,
              color_breakdown: "black2s",
            },
          ],
          warehouses: [],
          sources: [
            {
              allocation_id: "alloc-1",
              receiving_id: "rec-1",
              receiving_no: "RCV-261129-0001",
              package_id: "pkg-1",
              item_id: "item-1",
              package_no: 1,
              received_on: "2026-11-29",
              gate: currentGate,
              quantity_pairs: 12,
              color_breakdown: "black2s",
              method: "auto",
            },
          ],
        },
      ],
    }),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/stock-transfers`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/stock`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/write-offs`, () =>
    HttpResponse.json([]),
  ),
  http.put(`${TEST_API_BASE_URL}/api/wholesale/supplier-vouchers/v-1/receiving-gate`, async ({ request }) => {
    const body = (await request.json()) as { gate: string; version_id?: number };
    gateUpdatePayload = body;
    currentGate = body.gate;
    return HttpResponse.json({ gate: currentGate });
  }),
);

beforeAll(() => {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as typeof ResizeObserver;
  }
  server.listen({ onUnhandledRequest: "bypass" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  currentGate = "Gate A";
  gateUpdatePayload = null;
});
afterAll(() => server.close());

describe("PurchasePage receiving gate switcher", () => {
  it("changes the receiving gate and refreshes route and receiving records", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const toast = vi.fn();

    render(
      <QueryClientProvider client={qc}>
        <ToastContext.Provider value={toast}>
          <PurchasePage
            session={TEST_SESSION}
            voucherId="v-1"
            voucherNo="VCH-261129-0001"
            initialTab="arrived"
            onClose={vi.fn()}
          />
        </ToastContext.Provider>
      </QueryClientProvider>,
    );

    const gateInput = await screen.findByLabelText("Gate");
    expect(gateInput).toHaveValue("Gate A");

    await user.click(screen.getByRole("button", { name: "Expand A1001" }));
    expect((await screen.findAllByText(/Gate A/)).length).toBeGreaterThan(0);

    await user.clear(gateInput);
    await user.type(gateInput, "Gate B");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(gateInput).toHaveValue("Gate A");

    await user.clear(gateInput);
    await user.type(gateInput, "Gate B");
    await user.click(screen.getByRole("button", { name: "Save gate" }));

    await vi.waitFor(() => {
      expect(gateUpdatePayload).toEqual({ gate: "Gate B", version_id: 1 });
    });

    await vi.waitFor(() => {
      expect(screen.getByLabelText("Gate")).toHaveValue("Gate B");
      expect(screen.getAllByText(/Gate B/).length).toBeGreaterThan(0);
    });

    await user.click(screen.getByRole("tab", { name: "1. Route" }));
    expect((await screen.findAllByText("Gate B")).length).toBeGreaterThan(0);
  });
});
