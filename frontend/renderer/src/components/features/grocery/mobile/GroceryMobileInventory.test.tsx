// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { GroceryMobileInventory } from "./GroceryMobileInventory";
import {
  TEST_API_BASE_URL,
  TEST_SESSION,
  renderWithToast,
} from "../groceryTestUtils";

const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/grocery/next-stock-code`, () =>
    HttpResponse.json({ next_code: "STK20" }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

describe("GroceryMobileInventory", () => {
  it("keeps Buy/Pc and Buy/Box synchronized and submits JSON Content-Type plus /inventory/adjust when Buy cost changes", async () => {
    const user = userEvent.setup();
    let productPutContentType: string | null = null;
    let adjustContentType: string | null = null;
    let adjustBody: any = null;

    server.use(
      http.put(`${TEST_API_BASE_URL}/api/grocery/products/11`, async ({ request }) => {
        productPutContentType = request.headers.get("content-type");
        return HttpResponse.json({ id: 11, name: "Milk Powder" });
      }),
      http.post(`${TEST_API_BASE_URL}/api/grocery/inventory/adjust`, async ({ request }) => {
        adjustContentType = request.headers.get("content-type");
        adjustBody = await request.json();
        return HttpResponse.json({ ok: true });
      }),
    );

    const onInventoryUpdated = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <GroceryMobileInventory
        session={TEST_SESSION}
        userRole="admin"
        branchId="branch-1"
        products={[
          {
            id: 11,
            name: "Milk Powder",
            sku_code: "STK1",
            category: "Dairy",
            units_per_box: 12,
            box_selling_price: 36000,
            selling_price_per_piece: 3000,
            low_stock_threshold: 2,
          },
        ]}
        inventory={[
          {
            product_id: 11,
            boxes_in_stock: 3,
            pieces_in_stock: 0,
            buying_price_box: 24000,
            buying_price_piece: 2000,
          },
        ]}
        categories={[{ id: 1, name: "Dairy" }]}
        lang="en"
        onInventoryUpdated={onInventoryUpdated}
      />,
    );

    await user.click(screen.getByTitle("Edit"));

    const buyPieceInput = screen
      .getByText("Buy / Pc (MMK)")
      .parentElement?.querySelector("input") as HTMLInputElement;
    const buyBoxInput = screen
      .getByText("Buy / Box (MMK)")
      .parentElement?.querySelector("input") as HTMLInputElement;

    expect(buyPieceInput.value).toBe("2000");
    expect(buyBoxInput.value).toBe("24000");

    await user.clear(buyBoxInput);
    await user.type(buyBoxInput, "30000");
    expect(buyPieceInput.value).toBe("2000");

    await user.clear(buyPieceInput);
    await user.type(buyPieceInput, "2500");
    expect(buyBoxInput.value).toBe("30000");

    await user.click(screen.getByRole("button", { name: "Save Product" }));

    await waitFor(() => {
      expect(onInventoryUpdated).toHaveBeenCalledWith("inventory");
    });

    expect(productPutContentType).toContain("application/json");
    expect(adjustContentType).toContain("application/json");
    expect(adjustBody).toMatchObject({
      branch_id: "branch-1",
      product_id: 11,
      adjusted_units: 36,
      cost_per_piece: 2500,
    });
  });

  it("allows saving metadata edits for a negative-stock product when stock qty is untouched", async () => {
    const user = userEvent.setup();
    let adjustCalled = false;
    let putPayload: any = null;

    server.use(
      http.put(`${TEST_API_BASE_URL}/api/grocery/products/12`, async ({ request }) => {
        putPayload = await request.json();
        return HttpResponse.json({ id: 12, name: "Mineral Water 1L Updated" });
      }),
      http.post(`${TEST_API_BASE_URL}/api/grocery/inventory/adjust`, () => {
        adjustCalled = true;
        return HttpResponse.json({ ok: true });
      }),
    );

    const onInventoryUpdated = vi.fn().mockResolvedValue(undefined);
    const { showToast } = renderWithToast(
      <GroceryMobileInventory
        session={TEST_SESSION}
        branchId="branch-1"
        products={[
          {
            id: 12,
            name: "Mineral Water 1L",
            sku_code: "STK2",
            category: "Beverages",
            units_per_box: 12,
            selling_price_box: 6000,
            selling_price_piece: 500,
            low_stock_threshold: 2,
          },
        ]}
        inventory={[
          {
            product_id: 12,
            boxes_in_stock: -1,
            pieces_in_stock: 3,
            buying_price_box: 4800,
            buying_price_piece: 400,
          },
        ]}
        categories={[{ id: 2, name: "Beverages" }]}
        lang="en"
        onInventoryUpdated={onInventoryUpdated}
      />,
    );

    await user.click(screen.getByTitle("Edit"));

    const nameInput = screen.getByPlaceholderText("Enter product name...");
    await user.clear(nameInput);
    await user.type(nameInput, "Mineral Water 1L Updated");

    await user.click(screen.getByRole("button", { name: "Save Product" }));

    await waitFor(() => {
      expect(onInventoryUpdated).toHaveBeenCalledWith("inventory");
    });
    expect(adjustCalled).toBe(false);
    expect(putPayload?.name).toBe("Mineral Water 1L Updated");
    expect(showToast).not.toHaveBeenCalledWith("error", expect.anything());
  });

  it("keeps physical total_units unchanged and skips /inventory/adjust when only units_per_box changes", async () => {
    const user = userEvent.setup();
    let adjustCalled = false;
    let putBody: any = null;

    server.use(
      http.put(`${TEST_API_BASE_URL}/api/grocery/products/13`, async ({ request }) => {
        putBody = await request.json();
        return HttpResponse.json({ id: 13, name: "Biscuit Box", units_per_box: 24 });
      }),
      http.post(`${TEST_API_BASE_URL}/api/grocery/inventory/adjust`, () => {
        adjustCalled = true;
        return HttpResponse.json({ ok: true });
      }),
    );

    const onInventoryUpdated = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <GroceryMobileInventory
        session={TEST_SESSION}
        userRole="admin"
        branchId="branch-1"
        products={[
          {
            id: 13,
            name: "Biscuit Box",
            sku_code: "STK3",
            category: "Snacks",
            units_per_box: 12,
            selling_price_box: 12000,
            selling_price_piece: 1000,
            low_stock_threshold: 2,
          },
        ]}
        inventory={[
          {
            product_id: 13,
            boxes_in_stock: 2,
            pieces_in_stock: 0,
            buying_price_box: 9600,
            buying_price_piece: 800,
          },
        ]}
        categories={[{ id: 3, name: "Snacks" }]}
        lang="en"
        onInventoryUpdated={onInventoryUpdated}
      />,
    );

    await user.click(screen.getByTitle("Edit"));

    const pcsPerBoxInput = screen
      .getByText("Pcs in 1 Box")
      .parentElement?.querySelector("input") as HTMLInputElement;
    await user.clear(pcsPerBoxInput);
    await user.type(pcsPerBoxInput, "24");

    await user.click(screen.getByRole("button", { name: "Save Product" }));

    await waitFor(() => {
      expect(onInventoryUpdated).toHaveBeenCalledWith("inventory");
    });
    expect(putBody?.units_per_box).toBe(24);
    expect(adjustCalled).toBe(false);
  });

  it("preserves typed stocktake count on 409 STOCK_CHANGED, shows conflict details, and resubmits with current_version", async () => {
    const user = userEvent.setup();
    const adjustPayloads: any[] = [];

    server.use(
      http.put(`${TEST_API_BASE_URL}/api/grocery/products/14`, async () => {
        return HttpResponse.json({ id: 14, name: "Cooking Oil" });
      }),
      http.post(`${TEST_API_BASE_URL}/api/grocery/inventory/adjust`, async ({ request }) => {
        const body = await request.json();
        adjustPayloads.push(body);
        if (adjustPayloads.length === 1) {
          return HttpResponse.json(
            {
              detail: {
                code: "STOCK_CHANGED",
                current_version: 4,
                current_units: 18,
                recent_movements: [
                  {
                    id: 9,
                    ref_type: "SALE",
                    ref_id: 1,
                    qty_change: -2,
                    balance_after: 18,
                  },
                ],
              },
            },
            { status: 409 },
          );
        }
        return HttpResponse.json({ ok: true, new_units: 30, new_version: 5 });
      }),
    );

    const onInventoryUpdated = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <GroceryMobileInventory
        session={TEST_SESSION}
        userRole="admin"
        branchId="branch-1"
        products={[
          {
            id: 14,
            name: "Cooking Oil",
            sku_code: "STK4",
            category: "Pantry",
            units_per_box: 10,
            selling_price_box: 20000,
            selling_price_piece: 2000,
            low_stock_threshold: 2,
          },
        ]}
        inventory={[
          {
            product_id: 14,
            boxes_in_stock: 2,
            pieces_in_stock: 0,
            buying_price_box: 15000,
            buying_price_piece: 1500,
            inventory_version: 2,
          },
        ]}
        categories={[{ id: 4, name: "Pantry" }]}
        lang="en"
        onInventoryUpdated={onInventoryUpdated}
      />,
    );

    await user.click(screen.getByTitle("Edit"));

    const boxesInput = screen
      .getByText("Boxes on Hand")
      .parentElement?.querySelector("input") as HTMLInputElement;
    await user.clear(boxesInput);
    await user.type(boxesInput, "3");

    await user.click(screen.getByRole("button", { name: "Save Product" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Before: 20");
    expect(alert).toHaveTextContent("Now: 18 pc");
    expect(alert).toHaveTextContent("Sale");
    // Movement details are collapsed by default until View details is clicked
    expect(alert).not.toHaveTextContent("-2 pc");
    await user.click(screen.getByRole("button", { name: "View details" }));
    expect(alert).toHaveTextContent("-2 pc");
    expect(boxesInput.value).toBe("3");
    expect(adjustPayloads[0]?.expected_version).toBe(2);

    await user.click(
      screen.getByRole("button", { name: "I've recounted — Save" }),
    );
    await user.click(screen.getByRole("button", { name: "Save Product" }));

    await waitFor(() => {
      expect(onInventoryUpdated).toHaveBeenCalledWith("inventory");
    });
    expect(adjustPayloads).toHaveLength(2);
    expect(adjustPayloads[1]?.expected_version).toBe(4);
    expect(adjustPayloads[1]?.adjusted_units).toBe(30);
  });

  it("disables direct On Hand Stock editing for non-admin staff and directs them to Stock In", async () => {
    const user = userEvent.setup();
    renderWithToast(
      <GroceryMobileInventory
        session={TEST_SESSION}
        branchId="branch-1"
        products={[
          {
            id: 15,
            name: "Sugar",
            sku_code: "STK5",
            category: "Pantry",
            units_per_box: 10,
            selling_price_box: 15000,
            selling_price_piece: 1500,
            low_stock_threshold: 2,
          },
        ]}
        inventory={[
          {
            product_id: 15,
            boxes_in_stock: 4,
            pieces_in_stock: 0,
            buying_price_box: 12000,
            buying_price_piece: 1200,
          },
        ]}
        categories={[{ id: 4, name: "Pantry" }]}
        lang="en"
        onInventoryUpdated={vi.fn()}
      />,
    );

    await user.click(screen.getByTitle("Edit"));
    expect(screen.getByText("Admin only — use Stock In")).toBeInTheDocument();
    const boxesInput = screen
      .getByText("Boxes on Hand")
      .parentElement?.querySelector("input") as HTMLInputElement;
    expect(boxesInput).toBeDisabled();
  });
});
