// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@renderer/lib/toast";
import { TEST_SESSION } from "../../grocery/groceryTestUtils";
import { WarehouseTransferPage } from "./WarehouseTransferPage";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("WarehouseTransferPage", () => {
  it("lists available warehouse stock, submits a warehouse-to-warehouse transfer, and calls onBack", async () => {
    let posted: unknown = null;
    server.use(
      http.get("*/api/wholesale/places/recent", () =>
        HttpResponse.json({ warehouses: ["Main Warehouse", "Branch Warehouse"], gates: [] }),
      ),
      http.get("*/api/wholesale/stock-transfers", () => HttpResponse.json([])),
      http.get("*/api/wholesale/inventory/stock", () =>
        HttpResponse.json([
          {
            stock_code: "A1001",
            description: "Classic Sandal",
            product_group: "man",
            on_hand_pairs: 12,
            warehouse_pairs: 12,
            locations: [
              {
                location: "Main Warehouse",
                on_hand_pairs: 12,
                warehouse_pairs: 12,
                is_warehouse: true,
                colors: "black2s",
                warehouse_colors: "black2s",
                last_moved_on: "2026-12-01",
              },
            ],
            sources: [],
            voucher_nos: [],
            shipment_nos: [],
            order_nos: [],
            receiving_nos: [],
            status: "in_stock",
            last_activity_on: "2026-12-01",
            has_receiving_history: true,
          },
        ]),
      ),
      http.post("*/api/wholesale/stock-transfers", async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ transfer_id: "tr-1" }, { status: 201 });
      }),
    );

    const onBack = vi.fn();
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <WarehouseTransferPage session={TEST_SESSION} onBack={onBack} />
        </ToastProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("A1001")).toBeTruthy();

    const toInput = screen.getByPlaceholderText("Destination warehouse");
    await user.clear(toInput);
    await user.type(toInput, "Branch Warehouse");

    await user.click(screen.getByRole("button", { name: "Transfer colors for A1001" }));
    await user.click(screen.getByRole("button", { name: "Black" }));
    const blackInput = await screen.findByLabelText("black quantity");
    await user.clear(blackInput);
    await user.type(blackInput, "1");

    await user.click(screen.getByRole("button", { name: "Transfer stock" }));

    await waitFor(() =>
      expect(posted).toMatchObject({
        source_kind: "warehouse",
        from_location: "Main Warehouse",
        to_location: "Branch Warehouse",
        auto_confirm: true,
        lines: [{ stock_code: "A1001", color_breakdown: "black1s", unit: "set" }],
      }),
    );
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });
});
