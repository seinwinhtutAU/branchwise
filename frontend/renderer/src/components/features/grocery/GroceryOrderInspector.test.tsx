// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { GroceryPosSystem } from "./GroceryPosSystem";
import { TEST_API_BASE_URL, TEST_SESSION, createDeferred, renderWithToast } from "./groceryTestUtils";

vi.mock("@renderer/lib/useIsMobile", () => ({ useIsMobile: () => false }));
const common = { order_id: 41, order_version: 1, created_at: "2026-11-30T12:00:00Z", product_id: 1, pieces_per_box: 1 };
const purchases = [
  { ...common, id: 1, product_name: "Tea", purchase_order_no: "P-TEST", purchase_date: "2026-11-30", supplier_id: 1, supplier_name: "Supplier", boxes_qty: 0, pieces_qty: 1, price_per_piece: 100, total_landed_cost: 100 },
  { ...common, id: 2, product_id: 2, product_name: "Rice", purchase_order_no: "P-TEST", purchase_date: "2026-11-30", supplier_id: 1, supplier_name: "Supplier", boxes_qty: 0, pieces_qty: 1, price_per_piece: 200, total_landed_cost: 200 },
];
const sales = [
  { ...common, id: 11, product_name: "Tea", sale_order_no: "S-TEST", sale_date: "2026-11-30", boxes_sold: 0, pieces_sold: 1, price_per_piece: 100, total_amount: 100, paid_amount: 100 },
  { ...common, id: 12, product_id: 2, product_name: "Rice", sale_order_no: "S-TEST", sale_date: "2026-11-30", boxes_sold: 0, pieces_sold: 1, price_per_piece: 200, total_amount: 200, paid_amount: 200 },
];
const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/grocery/meta`, () => HttpResponse.json({ products: [], suppliers: [], categories: [], payment_methods: [] })),
  http.get(`${TEST_API_BASE_URL}/api/grocery/inventory`, () => HttpResponse.json([])),
  http.get(`${TEST_API_BASE_URL}/api/grocery/movements`, () => HttpResponse.json([])),
  http.get(`${TEST_API_BASE_URL}/api/grocery/purchases`, () => HttpResponse.json(purchases)),
  http.get(`${TEST_API_BASE_URL}/api/grocery/sales`, () => HttpResponse.json(sales)),
  http.get(`${TEST_API_BASE_URL}/api/grocery/purchase-order/41`, () => HttpResponse.json(purchases)),
  http.get(`${TEST_API_BASE_URL}/api/grocery/sale-order/41`, () => HttpResponse.json(sales)),
);
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => { cleanup(); server.resetHandlers(); });
afterAll(() => server.close());

describe("complete order inspector", () => {
  it.each([
    ["groceryPurchases", "P-TEST", "Stock In Order Summary"],
    ["grocerySales", "S-TEST", "Overall Order Summary"],
  ])("shows the whole order after a product filter in %s", async (section, orderNo, summary) => {
    const user = userEvent.setup();
    renderWithToast(<GroceryPosSystem session={TEST_SESSION} activeSubSection={section} />);
    const order = await screen.findByText(orderNo);
    const search = screen.getAllByRole("textbox")[0];
    await user.type(search, "Tea");
    await user.click(order);
    await screen.findByText(summary);
    const headings = screen.getAllByText("Rice");
    expect(headings.length).toBeGreaterThan(0);
    expect(screen.getByText(/2 items/)).toBeInTheDocument();
    expect(screen.getAllByText(/300/).length).toBeGreaterThan(0);
  });

  it("does not display a partial summary when complete order loading fails", async () => {
    server.use(http.get(`${TEST_API_BASE_URL}/api/grocery/purchase-order/41`, () => HttpResponse.json({ detail: "Please refresh and retry" }, { status: 503 })));
    const user = userEvent.setup();
    renderWithToast(<GroceryPosSystem session={TEST_SESSION} activeSubSection="groceryPurchases" />);
    await user.click(await screen.findByText("P-TEST"));
    expect(await screen.findByRole("status")).toHaveTextContent("Please refresh and retry");
    expect(screen.queryByText("Stock In Order Summary")).not.toBeInTheDocument();
  });

  it("does not show an earlier response after selecting another order", async () => {
    const pending = createDeferred<Response>();
    let firstRequested = false;
    const second = [{ ...purchases[0], id: 3, order_id: 42, purchase_order_no: "P-SECOND", product_name: "Coffee" }];
    server.use(
      http.get(`${TEST_API_BASE_URL}/api/grocery/purchases`, () => HttpResponse.json([...purchases, ...second])),
      http.get(`${TEST_API_BASE_URL}/api/grocery/purchase-order/41`, () => { firstRequested = true; return pending.promise; }),
      http.get(`${TEST_API_BASE_URL}/api/grocery/purchase-order/42`, () => HttpResponse.json(second)),
    );
    const user = userEvent.setup();
    renderWithToast(<GroceryPosSystem session={TEST_SESSION} activeSubSection="groceryPurchases" />);
    await user.click(await screen.findByText("P-TEST"));
    await waitFor(() => expect(firstRequested).toBe(true));
    await user.click(screen.getByText("P-SECOND"));
    await screen.findByText("Stock In Order Summary");
    pending.resolve(HttpResponse.json(purchases));
    await waitFor(() => expect(screen.getByText("Stock In Order: P-SECOND")).toBeInTheDocument());
    expect(screen.queryByText("Stock In Order: P-TEST")).not.toBeInTheDocument();
  });
});
