// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { GroceryMobileHistory } from "./GroceryMobileHistory";
import {
  TEST_API_BASE_URL,
  TEST_SESSION,
  renderWithToast,
} from "../groceryTestUtils";

const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/grocery/daily-closings`, () => HttpResponse.json([])),
  http.get(`${TEST_API_BASE_URL}/api/grocery/general-costs`, () => HttpResponse.json([])),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

describe("GroceryMobileHistory", () => {
  it("blocks deletion when a partially displayed purchase has multiple lines", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    let deletedIds: number[] = [];
    server.use(
      http.get(`${TEST_API_BASE_URL}/api/grocery/purchase-order`, () => HttpResponse.json([{ id: 1 }, { id: 2 }])),
      http.post(`${TEST_API_BASE_URL}/api/grocery/purchases/batch-delete`, async ({ request }) => {
        deletedIds = ((await request.json()) as { ids: number[] }).ids;
        return HttpResponse.json({ deleted_count: deletedIds.length });
      }),
    );
    const { showToast } = renderWithToast(<GroceryMobileHistory session={TEST_SESSION} branchId="branch-1" lang="en" sales={[]} movements={[]} closings={[]} initialSubTab="stockIn" purchases={[{
      id: 1, product_id: 1, product_name: "Tea", purchase_order_no: "P-123", purchase_date: "2026-11-29", created_at: "2026-11-29T10:00:00Z", supplier_id: 1, supplier_name: "Supplier", boxes_qty: 1, pieces_qty: 0, pieces_per_box: 1, price_per_box: 100, total_landed_cost: 100,
    }]} />);
    await user.click(screen.getByText("P-123"));
    await user.click(screen.getByRole("button", { name: "Delete Stock In Order" }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("error", expect.stringContaining("temporarily read-only")));
    expect(deletedIds).toEqual([]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("blocks deletion when a partially displayed sale has multiple lines", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let deletedIds: number[] = [];
    server.use(
      http.get(`${TEST_API_BASE_URL}/api/grocery/sale-order`, () => HttpResponse.json([{ id: 1 }, { id: 2 }])),
      http.post(`${TEST_API_BASE_URL}/api/grocery/sales/batch-delete`, async ({ request }) => {
        deletedIds = ((await request.json()) as { ids: number[] }).ids;
        return HttpResponse.json({ deleted_count: deletedIds.length });
      }),
    );
    const { showToast } = renderWithToast(<GroceryMobileHistory session={TEST_SESSION} branchId="branch-1" lang="en" purchases={[]} movements={[]} closings={[]} sales={[{
      id: 1, product_id: 1, product_name: "Tea", sale_order_no: "S-123", sale_date: "2026-11-29", created_at: "2026-11-29T10:00:00Z", customer_name: "Customer", payment_method: "Cash", boxes_sold: 1, pieces_sold: 0, total_amount: 100, paid_amount: 100, debt_amount: 0,
    }]} />);
    await user.click(screen.getByText("S-123"));
    await user.click(screen.getByRole("button", { name: "Delete Sale Order" }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("error", expect.stringContaining("temporarily read-only")));
    expect(deletedIds).toEqual([]);
  });

  it("loads the complete sale before editing and blocks legacy rows without an order number", async () => {
    const user = userEvent.setup();
    const onEditSale = vi.fn();
    server.use(http.get(`${TEST_API_BASE_URL}/api/grocery/sale-order`, () => HttpResponse.json([{
      id: 501, product_id: 11, product_name: "Tea Pack", sale_order_no: "S261127-0001",
      sale_image_url: "https://cdn.example.com/slip-kpay.jpg", sale_image_urls: ["https://cdn.example.com/slip-kpay.jpg"],
      total_amount: 12000, paid_amount: 12000, debt_amount: 0,
    }])));

    const { showToast } = renderWithToast(
      <GroceryMobileHistory
        session={TEST_SESSION}
        branchId="branch-1"
        branchName="Main Branch"
        lang="en"
        purchases={[]}
        movements={[]}
        closings={[]}
        onEditSale={onEditSale}
        sales={[
          {
            id: 501,
            product_id: 11,
            product_name: "Tea Pack",
            sale_date: "2026-11-27",
            created_at: "2026-11-27T10:00:00Z",
            customer_name: "Real Order Customer",
            payment_method: "KBZPay",
            sale_order_no: "S261127-0001",
            boxes_sold: 1,
            pieces_sold: 0,
            total_amount: 12000,
            paid_amount: 12000,
            debt_amount: 0,
            // Product photo must NEVER become a payment slip
            image_url: "https://cdn.example.com/product-tea.jpg",
            image_urls: ["https://cdn.example.com/product-tea.jpg"],
            sale_image_url: "https://cdn.example.com/slip-kpay.jpg",
            sale_image_urls: ["https://cdn.example.com/slip-kpay.jpg"],
          },
          {
            id: 502,
            product_id: 11,
            product_name: "Tea Pack",
            sale_date: "2026-11-27",
            created_at: "2026-11-27T09:00:00Z",
            customer_name: "Legacy No-Slip Customer",
            payment_method: "Cash",
            sale_order_no: null,
            boxes_sold: 1,
            pieces_sold: 0,
            total_amount: 12000,
            paid_amount: 12000,
            debt_amount: 0,
            // Product has photo, sale has NO slip
            image_url: "https://cdn.example.com/product-tea.jpg",
            image_urls: ["https://cdn.example.com/product-tea.jpg"],
            sale_image_url: null,
            sale_image_urls: [],
          },
        ]}
      />,
    );

    // 1. Real order: Edit Sale receives only slip-kpay.jpg and hasRealOrderNo: true
    await user.click(screen.getByText("S261127-0001"));
    await user.click(screen.getByRole("button", { name: /Edit Sale Order/i }));

    await waitFor(() => expect(onEditSale).toHaveBeenCalledTimes(1));
    const firstArg = onEditSale.mock.calls[0][0];
    expect(firstArg.hasRealOrderNo).toBe(true);
    expect(firstArg.images).toEqual(["https://cdn.example.com/slip-kpay.jpg"]);

    // 2. Legacy rows without a real order number cannot be safely replaced.
    await user.click(screen.getByText("Legacy No-Slip Customer"));
    await user.click(screen.getByRole("button", { name: /Edit Sale Order/i }));

    expect(onEditSale).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith("error", expect.stringContaining("no order number"));
  });

  it("formats BOX-only stock movements as boxes instead of pcs", async () => {
    const user = userEvent.setup();
    renderWithToast(
      <GroceryMobileHistory
        session={TEST_SESSION}
        branchId="branch-1"
        branchName="Main Branch"
        lang="en"
        sales={[]}
        purchases={[]}
        closings={[]}
        movements={[
          {
            id: 501,
            product_id: 21,
            product_name: "Ness",
            units_per_box: 1,
            unit_mode: "BOX",
            ref_type: "PURCHASE",
            ref_id: 1,
            qty_change: 2,
            balance_after: 4,
            created_at: "2026-11-27T10:00:00Z",
          },
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Changes/i }));
    expect(screen.getByText("+2 boxes")).toBeInTheDocument();
    expect(screen.getByText(/Stock:\s*4 boxes/i)).toBeInTheDocument();
  });
});
