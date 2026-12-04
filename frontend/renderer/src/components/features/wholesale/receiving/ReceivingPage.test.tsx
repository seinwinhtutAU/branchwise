// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { ToastContext } from "@renderer/lib/useToast";
import {
  TEST_API_BASE_URL,
  TEST_SESSION,
} from "../../grocery/groceryTestUtils";
import { ReceivingPage } from "./ReceivingPage";
import { ReceivingAllocationPage } from "./ReceivingAllocationPage";
import { GateStockInPage } from "./GatePutInWarehouseControl";
import { ReceivingPackagesTable } from "./ReceivingPackagesTable";
import { type Receiving } from "./receivings";

const GATES_SUMMARY = {
  all_gates: {
    gate_count: 1,
    receiving_count: 1,
    package_count: 1,
    opened_package_count: 1,
    total_pairs: 9,
    waiting_pairs: 9,
  },
  gates: [
    {
      gate: "North City Gate",
      receiving_count: 1,
      package_count: 1,
      opened_package_count: 1,
      total_pairs: 9,
      waiting_pairs: 9,
      last_received_on: "2026-11-28",
    },
  ],
};

const RECEIVINGS = [
  {
    receiving_id: "rec-1",
    receiving_no: "RCV-261128-0001",
    shipment_id: null,
    stop_id: null,
    shipment_no: null,
    voucher_no: null,
    supplier_id: null,
    supplier_name: "",
    gate: "North City Gate",
    received_on: "2026-11-28",
    total_packages: 1,
    total_quantity_pairs: 0,
    total_unit: "set",
    version_id: 1,
    costs: [],
    packages: [
      {
        package_id: "pkg-1",
        package_no: 1,
        opened: true,
        received_on: "2026-11-28",
        note: "",
        items: [
          {
            item_id: "item-1",
            stock_code: "A1001",
            description: "Classic Sandal",
            product_group: "man",
            color_breakdown: "black1s,black3p",
            quantity: 1.5,
            quantity_pairs: 9,
            unit: "set",
            unit_conversions: { pair: 1, set: 6, dozen: 12 },
            allocations: [
              {
                allocation_id: "alloc-1",
                voucher_id: "v-1",
                voucher_no: "VCH-261128-0001",
                voucher_line_id: "vl-1",
                supplier_name: "Supplier A",
                quantity_pairs: 6,
                color_breakdown: "black1s",
                is_manual: false,
              },
            ],
          },
        ],
      },
    ],
  },
];

const PRODUCT_LIST = [
  {
    stock_code: "A1001",
    description: "Classic Sandal",
    product_group: "man",
    inventory_groups: ["man"],
    unit: "set",
    unit_conversions: { pair: 1, set: 6, dozen: 12 },
    total_received_pairs: 9,
    color_breakdown: "black1s,black3p",
    matched_vouchers: [
      {
        voucher_id: "v-1",
        voucher_no: "VCH-261128-0001",
        supplier_name: "Supplier A",
        quantity_pairs: 6,
        is_manual: false,
      },
    ],
    unmatched_pairs: 3,
    in_warehouse_pairs: 0,
    waiting_at_gate_pairs: 9,
    warehouses: [],
    gates: ["North City Gate"],
    sources: [
      {
        receiving_id: "rec-1",
        receiving_no: "RCV-261128-0001",
        package_id: "pkg-1",
        package_no: 1,
        item_id: "item-1",
        gate: "North City Gate",
        received_on: "2026-11-28",
        supplier_name: "",
        voucher_no: null,
        quantity_pairs: 9,
        color_breakdown: "black1s,black3p",
        unit: "set",
        unit_conversions: { pair: 1, set: 6, dozen: 12 },
        allocations: RECEIVINGS[0].packages[0].items[0].allocations,
        unmatched_pairs: 3,
      },
    ],
  },
];

const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings/items/:itemId/eligible-vouchers`, () => HttpResponse.json({ voucher_ids: ["v-1", "v-2"] })),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings/gates-summary`, () =>
    HttpResponse.json(GATES_SUMMARY),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings`, () =>
    HttpResponse.json(RECEIVINGS),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings/product-list`, () =>
    HttpResponse.json(PRODUCT_LIST),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings/pending-needs`, () =>
    HttpResponse.json({
      product_count: 1,
      total_remaining_pairs: 12,
      gate_product_count: 1,
      gate_total_remaining_pairs: 12,
      products: [
        {
          stock_code: "A1001",
          display_stock_code: "A1001",
          description: "Classic Sandal",
          product_group: "man",
          unit: "set",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          ordered_pairs: 21,
          received_pairs: 9,
          remaining_pairs: 12,
          gate_remaining_pairs: 12,
          remaining_colors: { black: 12 },
        },
      ],
    }),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/suppliers`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/suppliers`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/places/recent`, () =>
    HttpResponse.json({ gates: ["North City Gate"], warehouses: ["Main Warehouse"] }),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/master-data/places/roles`, () =>
    HttpResponse.json({ gates: ["North City Gate"], warehouses: ["Main Warehouse"] }),
  ),
  http.get(`${TEST_API_BASE_URL}/api/wholesale/stock-transfers/gate-pool`, () =>
    HttpResponse.json({
      gate: "North City Gate",
      products: [
        {
          stock_code: "A1001",
          description: "Classic Sandal",
          product_group: "man",
          unit_conversions: { pair: 1, set: 6, dozen: 12 },
          counted_pairs: { black: 9 },
          moved_pairs: {},
          left_pairs: { black: 9 },
        },
      ],
      counted_pairs: 9,
      moved_pairs: 0,
      waiting_pairs: 9,
      transfers: [
        {
          transfer_id: "TRF-001",
          source_kind: "gate",
          from_location: "North City Gate",
          to_location: "Main Warehouse",
          moved_on: "2026-11-28",
          status: "confirmed",
          note: "",
          lines: [
            {
              line_id: "TRL-001",
              stock_code: "A1001",
              color_breakdown: "black1s",
              quantity_pairs: 6,
              unit: "set",
              unit_conversions: { pair: 1, set: 6, dozen: 12 },
            },
          ],
        },
      ],
    }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

describe("ReceivingPage", () => {
  it("renders Supplier-style Gate Home, Daily Records, Product List, and opens Daily Package + Products editor", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const showToast = vi.fn();

    render(
      <QueryClientProvider client={qc}>
        <ToastContext.Provider value={showToast}>
          <ReceivingPage session={TEST_SESSION} />
        </ToastContext.Provider>
      </QueryClientProvider>,
    );

    // 1. Home Overview: Gate directory + 2 KPI cards (Left to receive [products + qty], At Gate) + Daily Records
    await waitFor(() => {
      expect(screen.getAllByText("North City Gate").length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText("Left to receive")).toBeInTheDocument();
      expect(screen.getByText("1 product")).toBeInTheDocument();
      expect(screen.getByText("2 sets")).toBeInTheDocument();
    });
    expect(screen.getAllByText("At Gate").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("combobox", { name: "Filter by date" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /stock in warehouse/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Daily Receiving/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Open/i })).toBeInTheDocument();
    expect(screen.queryByText("RCV-261128-0001")).not.toBeInTheDocument();
    expect(screen.queryByText("VCH-261128-0001")).not.toBeInTheDocument();

    // 2. Date-grouped Product List shows products and colors only
    await user.click(screen.getByRole("tab", { name: /Receiving Products/i }));
    await waitFor(() => {
      expect(screen.getByText("Classic Sandal")).toBeInTheDocument();
    });
    expect(screen.getByRole("columnheader", { name: "Product" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Received" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Allocation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Package" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Total Received" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Status" })).not.toBeInTheDocument();

    // Allocations have their own workspace, including assignment and adjustment.
    expect(await screen.findByRole("button", { name: /Review allocations 1/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Review allocations/ }));
    expect(screen.getByRole("heading", { name: "Receiving allocations" })).toBeInTheDocument();
    expect(await screen.findByRole("columnheader", { name: "Allocated" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Unallocated" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /View allocation details for A1001/ }));
    expect(screen.getAllByText("VCH-261128-0001").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole("columnheader", { name: "Customer" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole("columnheader", { name: "Supplier" }).length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByRole("button", { name: "Adjust" }));
    expect(screen.getByRole("heading", { name: "Correct allocation" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Assign" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Unallocated \(1\)/ }));
    expect(screen.getByText("Classic Sandal")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to receiving" }));

    // 2b. Warehouse History tab on Home (date-grouped)
    await user.click(screen.getByRole("tab", { name: /Warehouse History/i }));
    await waitFor(() => {
      expect(screen.getByRole("columnheader", { name: "Warehouse" })).toBeInTheDocument();
    });
    expect(screen.getByText(/28 Nov 2026 \(1\)/)).toBeInTheDocument();
    expect(screen.getByText("Main Warehouse")).toBeInTheDocument();
    const productsToggle = screen.getByRole("button", { name: "1 product" });
    expect(productsToggle).toHaveAttribute("aria-expanded", "false");
    await user.click(productsToggle);
    expect(productsToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("columnheader", { name: "Product" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Colors" })).toBeInTheDocument();
    expect(screen.getByText("A1001")).toBeInTheDocument();
    await user.click(productsToggle);
    expect(screen.queryByRole("columnheader", { name: "Colors" })).not.toBeInTheDocument();

    // 2c. Stock in warehouse popover uses "Stock in date" and has no inline history list
    await user.click(screen.getByRole("button", { name: /stock in warehouse/i }));
    await waitFor(() => {
      expect(screen.getByLabelText("Stock in date")).toBeInTheDocument();
    });
    expect(screen.queryByText("Warehouse history")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to receiving" }));

    // 3. Open Daily Editor via Record Receiving modal -> Start Receiving
    await user.click(screen.getByRole("button", { name: /Record Receiving/i }));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    expect(screen.getByLabelText("Receiving Date")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start Receiving" }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Package #1" })).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Stock in warehouse" })).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Receiving gate" })).toHaveValue(
      "North City Gate",
    );

    // 4. Product popup & Left to receive in Colors
    await user.click(screen.getByRole("button", { name: "Stock code 1" }));
    await waitFor(() => {
      expect(screen.getByText("Still needed")).toBeInTheDocument();
    });
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Colors for A1001" }));
    await waitFor(() => {
      expect(screen.getByText("Left to receive:")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /White/i })).not.toBeDisabled();
  });
  it("keeps the selected package when a product is added and packages are updated", async () => {
    const user = userEvent.setup();
    const original = RECEIVINGS[0] as unknown as Receiving;
    const second = { ...original.packages[0], package_id: "pkg-2", package_no: 2, items: [] };
    const receiving = { ...original, packages: [original.packages[0], second] };
    const addItem = vi.fn();
    const renderTable = (value: Receiving) => <ReceivingPackagesTable
      receiving={value} checkedReceiving={value} expected={{ stockCodes: new Set(), colorsByStockCode: new Map() }}
      expectedPairs={0} allProblems={[]} packageSearch="" setPackageSearch={vi.fn()}
      filteredPackagesWithIndex={value.packages.map((pkg, originalIndex) => ({ pkg, originalIndex }))}
      counted={0} addItem={addItem} removeItem={vi.fn()} setStockCode={vi.fn()} setColorQty={vi.fn()} standalone
    />;
    const view = render(renderTable(receiving));
    await user.click(screen.getByRole("button", { name: /Package #2.*Not counted/i }));
    expect(screen.getByRole("heading", { name: "Package #2" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add product" }));
    expect(addItem).toHaveBeenCalledWith(1);
    view.rerender(renderTable({ ...receiving, packages: [...receiving.packages] }));
    expect(screen.getByRole("heading", { name: "Package #2" })).toBeInTheDocument();
  });

  it("uses a color picker to move only the selected quantity", async () => {
    let posted: unknown;
    server.use(http.post(`${TEST_API_BASE_URL}/api/wholesale/stock-transfers`, async ({ request }) => {
      posted = await request.json();
      return HttpResponse.json({ transfer_id: "new-transfer" });
    }));
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onBack = vi.fn();
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><GateStockInPage session={TEST_SESSION} gate="North City Gate" onBack={onBack} /></ToastContext.Provider></QueryClientProvider>);
    expect(screen.getByRole("heading", { name: "Stock in warehouse" })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Stock in colors for A1001" }));
    await user.click(screen.getByRole("button", { name: "Black" }));
    const quantity = screen.getByLabelText("black quantity");
    await user.clear(quantity);
    await user.type(quantity, "1");
    await user.click(screen.getByRole("button", { name: "Stock in warehouse" }));
    await waitFor(() => expect(posted).toMatchObject({ source_kind: "gate", from_location: "North City Gate", to_location: "Main Warehouse", lines: [{ stock_code: "A1001", color_breakdown: "black1s", unit: "set" }] }));
    await waitFor(() => expect(onBack).toHaveBeenCalled());
  });

  it("loads stock for the chosen gate and clears the previous selection", async () => {
    server.use(http.get(`${TEST_API_BASE_URL}/api/wholesale/stock-transfers/gate-pool`, ({ request }) => {
      const gate = new URL(request.url).searchParams.get("gate");
      return HttpResponse.json({ gate, products: gate === "Gate B" ? [] : [{ stock_code: "A1001", description: "Classic Sandal", unit_conversions: { pair: 1, set: 6, dozen: 12 }, left_pairs: { black: 9 } }], transfers: [] });
    }));
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><GateStockInPage session={TEST_SESSION} gate="North City Gate" onBack={vi.fn()} /></ToastContext.Provider></QueryClientProvider>);
    await user.click(await screen.findByRole("button", { name: "Stock in colors for A1001" }));
    await user.click(screen.getByRole("button", { name: "Black" }));
    const gateInput = screen.getByRole("combobox", { name: "Gate" });
    await user.clear(gateInput);
    await user.type(gateInput, "Gate B");
    expect(await screen.findByText("No saved stock is waiting at this gate.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stock in colors for A1001" })).not.toBeInTheDocument();
  });

  it("fills selected products without changing other product quantities", async () => {
    let posted: unknown;
    server.use(
      http.get(`${TEST_API_BASE_URL}/api/wholesale/stock-transfers/gate-pool`, () => HttpResponse.json({ gate: "North City Gate", products: [
        { stock_code: "A1001", description: "Sandal", unit_conversions: { pair: 1, set: 6, dozen: 12 }, left_pairs: { black: 9 } },
        { stock_code: "B1001", description: "Shoe", unit_conversions: { pair: 1, set: 6, dozen: 12 }, left_pairs: { white: 12 } },
      ], transfers: [{ to_location: "Main Warehouse" }] })),
      http.post(`${TEST_API_BASE_URL}/api/wholesale/stock-transfers`, async ({ request }) => { posted = await request.json(); return HttpResponse.json({}); }),
    );
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><GateStockInPage session={TEST_SESSION} gate="North City Gate" onBack={vi.fn()} /></ToastContext.Provider></QueryClientProvider>);
    await user.click(await screen.findByRole("checkbox", { name: "Select A1001" }));
    await user.click(screen.getByRole("button", { name: "Fill selected (1)" }));
    await user.click(screen.getByRole("button", { name: "Stock in warehouse" }));
    await waitFor(() => expect(posted).toMatchObject({ lines: [{ stock_code: "A1001", color_breakdown: "black1s,black3p", unit: "set" }] }));
  });

  it("shows warehouse history and keeps the stock-in draft across tabs", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><GateStockInPage session={TEST_SESSION} gate="North City Gate" onBack={vi.fn()} /></ToastContext.Provider></QueryClientProvider>);
    await user.click(await screen.findByRole("button", { name: "Fill all ready" }));
    await user.click(screen.getByRole("tab", { name: /Warehouse History/ }));
    expect(await screen.findByRole("columnheader", { name: "Warehouse" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "1 product" }));
    expect(screen.getByRole("columnheader", { name: "Colors" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /To stock in/ }));
    expect(screen.getByRole("button", { name: "Stock in colors for A1001" })).toHaveTextContent("black");
  });

  it("filters allocations by date and paginates the filtered rows", async () => {
    const products = Array.from({ length: 16 }, (_, i) => ({ ...PRODUCT_LIST[0], stock_code: `P${String(i).padStart(2, "0")}`, description: "Test product", sources: [{ ...PRODUCT_LIST[0].sources[0], received_on: i === 15 ? "2026-11-27" : "2026-11-28" }] }));
    server.use(http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings/product-list`, () => HttpResponse.json(products)));
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><ReceivingAllocationPage session={TEST_SESSION} gate="North City Gate" onBack={vi.fn()} /></ToastContext.Provider></QueryClientProvider>);
    expect(await screen.findByText("Page 1 of 2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Filter by date" }), "date");
    fireEvent.change(screen.getByLabelText("Selected date"), { target: { value: "2026-11-27" } });
    expect(screen.getByText("P15")).toBeInTheDocument();
    expect(screen.queryByText("P00")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next" })).not.toBeInTheDocument();
  });

  it("shows assigned and unallocated colors separately in expanded details", async () => {
    const source = { ...PRODUCT_LIST[0].sources[0], color_breakdown: "black2s,blue2s", quantity_pairs: 24, unmatched_pairs: 12, allocations: [{ ...PRODUCT_LIST[0].sources[0].allocations[0], quantity_pairs: 12, color_breakdown: "black1s,blue1s" }] };
    server.use(http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings/product-list`, () => HttpResponse.json([{ ...PRODUCT_LIST[0], total_received_pairs: 24, unmatched_pairs: 12, sources: [source] }])));
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onOpenVoucher = vi.fn();
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><ReceivingAllocationPage session={TEST_SESSION} gate="North City Gate" onBack={vi.fn()} onOpenVoucher={onOpenVoucher} /></ToastContext.Provider></QueryClientProvider>);
    await user.click(await screen.findByRole("button", { name: /View allocation details for A1001/ }));
    const voucherBtn = screen.getByRole("link", { name: "VCH-261128-0001" });
    expect(voucherBtn).toBeInTheDocument();
    await user.click(voucherBtn);
    expect(onOpenVoucher).toHaveBeenCalledWith("v-1");
    expect(screen.getAllByTitle("black: 1 set = 6 pairs")).toHaveLength(2);
    expect(screen.getAllByTitle("blue: 1 set = 6 pairs")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Assign" })).toBeInTheDocument();
  });

  it("does not invent unallocated colors when legacy allocation colors are missing", async () => {
    const source = { ...PRODUCT_LIST[0].sources[0], allocations: [{ ...PRODUCT_LIST[0].sources[0].allocations[0], color_breakdown: "" }] };
    server.use(http.get(`${TEST_API_BASE_URL}/api/wholesale/receivings/product-list`, () => HttpResponse.json([{ ...PRODUCT_LIST[0], sources: [source] }])));
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ToastContext.Provider value={vi.fn()}><ReceivingAllocationPage session={TEST_SESSION} gate="North City Gate" onBack={vi.fn()} /></ToastContext.Provider></QueryClientProvider>);
    await user.click(await screen.findByRole("button", { name: /View allocation details for A1001/ }));
    expect(screen.getByText(/Color details unavailable/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Assign" })).not.toBeInTheDocument();
  });

});
