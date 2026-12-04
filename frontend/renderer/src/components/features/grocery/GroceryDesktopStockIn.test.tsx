// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { GroceryDesktopStockIn } from "./GroceryDesktopStockIn";
import {
  TEST_API_BASE_URL,
  TEST_SESSION,
  renderWithToast,
} from "./groceryTestUtils";

const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/grocery/next-stock-code`, () =>
    HttpResponse.json({ next_code: "STK10" }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

const BASE_PRODUCTS = [
  {
    id: 11,
    name: "Sunflower Oil 1L",
    sku_code: "STK1",
    category: "Pantry",
    units_per_box: 12,
    box_selling_price: 30000,
    selling_price_per_piece: 2600,
    is_active: true,
  },
];

const BASE_INVENTORY = [
  {
    product_id: 11,
    buying_price_box: 24000,
    buying_price_piece: 2000,
    boxes_in_stock: 5,
    pieces_in_stock: 2,
  },
];

describe("GroceryDesktopStockIn", () => {
  it("creates an inline supplier with JSON Content-Type and refreshes meta", async () => {
    const user = userEvent.setup();
    let contentType: string | null = null;
    let body: unknown = null;

    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/suppliers`, async ({ request }) => {
        contentType = request.headers.get("content-type");
        body = await request.json();
        return HttpResponse.json({ id: 5, name: "Golden Lion" }, { status: 201 });
      }),
    );

    const onRefreshData = vi.fn().mockResolvedValue(undefined);
    const { showToast } = renderWithToast(
      <GroceryDesktopStockIn
        session={TEST_SESSION}
        branchId="branch-1"
        products={BASE_PRODUCTS}
        inventory={BASE_INVENTORY}
        categories={[]}
        suppliers={[{ id: 1, name: "Existing Supplier" }]}
        purchasesHistory={[]}
        onCancel={vi.fn()}
        onCompleted={vi.fn()}
        onRefreshData={onRefreshData}
      />,
    );

    await user.click(screen.getByRole("button", { name: "+" }));
    await user.type(screen.getByPlaceholderText("New supplier name..."), "Golden Lion");
    await user.click(screen.getByRole("button", { name: "Add Supplier" }));

    await waitFor(() => {
      expect(onRefreshData).toHaveBeenCalledWith("meta");
    });
    expect(contentType).toContain("application/json");
    expect(body).toEqual({ name: "Golden Lion" });
    expect(showToast).toHaveBeenCalledWith("success", 'Supplier "Golden Lion" added');
  });

  it("starts boxes, pcs, buying prices, and selling prices at 0 (no auto-fill), requires buying price, and submits purchase batch with JSON Content-Type", async () => {
    const user = userEvent.setup();
    let capturedContentType: string | null = null;
    let capturedPayload: any = null;

    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/purchases/batch`, async ({ request }) => {
        capturedContentType = request.headers.get("content-type");
        capturedPayload = await request.json();
        return HttpResponse.json({ ok: true, purchase_order_no: "IN-20261127-001" }, { status: 201 });
      }),
    );

    const onCompleted = vi.fn().mockResolvedValue(undefined);
    const { showToast } = renderWithToast(
      <GroceryDesktopStockIn
        session={TEST_SESSION}
        branchId="branch-1"
        products={BASE_PRODUCTS}
        inventory={BASE_INVENTORY}
        categories={[]}
        suppliers={[{ id: 1, name: "Myanmar Foods" }]}
        purchasesHistory={[]}
        onCancel={vi.fn()}
        onCompleted={onCompleted}
        onRefreshData={vi.fn()}
      />,
    );

    await user.selectOptions(screen.getByRole("combobox"), "1");
    await user.click(screen.getAllByRole("button", { name: /Add Product/i })[0]);
    await user.type(screen.getByPlaceholderText("Search product by name or code..."), "Sunflower");
    await user.click(screen.getByRole("button", { name: /Sunflower Oil 1L/i }));

    // Box Cost, Pc Cost, and Selling Prices must NOT auto-fill from inventory/catalog
    const boxCostInput = screen
      .getByText("Box Cost (MMK)")
      .parentElement?.querySelector("input") as HTMLInputElement;
    const pcCostInput = screen
      .getByText("Pc Cost (MMK)")
      .parentElement?.querySelector("input") as HTMLInputElement;
    const sellBoxInput = screen
      .getByText("Selling Price / Box (MMK)")
      .parentElement?.querySelector("input") as HTMLInputElement;
    const sellPcInput = screen
      .getByText("Selling Price / Pc (MMK)")
      .parentElement?.querySelector("input") as HTMLInputElement;
    expect(boxCostInput).toHaveValue("");
    expect(pcCostInput).toHaveValue("");
    expect(sellBoxInput).toHaveValue("");
    expect(sellPcInput).toHaveValue("");
    expect(screen.queryByText("Please enter buying price")).not.toBeInTheDocument();

    // Boxes & Pcs both start at 0
    const boxesInput = screen
      .getByText("Boxes")
      .parentElement?.querySelector("input") as HTMLInputElement;
    const pcsInput = screen
      .getByText("Pcs")
      .parentElement?.querySelector("input") as HTMLInputElement;
    expect(boxesInput).toHaveValue("0");
    expect(pcsInput).toHaveValue("0");

    await user.clear(boxesInput);
    await user.type(boxesInput, "2");
    expect(screen.getByText("Please enter buying price")).toBeInTheDocument();

    // Trying to add without entering Buying Price / Box is blocked
    await user.click(screen.getByRole("button", { name: "+ Add Item" }));
    expect(showToast).toHaveBeenCalledWith("error", "Please enter Buying Price / Box");

    // Typing Box Cost does NOT auto-fill Pc Cost and hides the buying price hint
    await user.type(boxCostInput, "24000");
    expect(pcCostInput).toHaveValue("");
    expect(screen.queryByText("Please enter buying price")).not.toBeInTheDocument();

    // Edit ONLY Selling Price / Box + Per-Product Shipping Cost
    const itemShippingInput = screen
      .getAllByText("Shipping Cost (MMK)")
      .at(-1)!
      .parentElement?.querySelector("input") as HTMLInputElement;

    await user.type(sellBoxInput, "32000");
    await user.type(itemShippingInput, "1500");

    await user.click(screen.getByRole("button", { name: "+ Add Item" }));
    await user.click(screen.getByRole("button", { name: "Confirm Stock In" }));

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledWith("purchases");
    });

    expect(capturedContentType).toContain("application/json");
    expect(capturedPayload.supplier_id).toBe(1);
    expect(capturedPayload.freight_total).toBe(1500);
    expect(capturedPayload.items).toHaveLength(1);
    expect(capturedPayload.items[0]).toMatchObject({
      product_id: 11,
      boxes_qty: 2,
      price_per_box: 24000,
      freight_portion: 1500,
      selling_price_box: 32000,
    });
    expect(capturedPayload.items[0]).not.toHaveProperty("selling_price_piece");
  });

  it("uses create-before-delete when editing a legacy purchase order without purchaseNo, preserving old rows if create fails", async () => {
    const user = userEvent.setup();
    const callOrder: string[] = [];

    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/purchases/batch`, () => {
        callOrder.push("create");
        return HttpResponse.json(
          { detail: "Insufficient validation on item" },
          { status: 400 },
        );
      }),
      http.post(`${TEST_API_BASE_URL}/api/grocery/purchases/batch-delete`, () => {
        callOrder.push("delete");
        return HttpResponse.json({ deleted: 2 });
      }),
    );

    const { showToast } = renderWithToast(
      <GroceryDesktopStockIn
        session={TEST_SESSION}
        branchId="branch-1"
        products={BASE_PRODUCTS}
        inventory={BASE_INVENTORY}
        categories={[]}
        suppliers={[{ id: 1, name: "Myanmar Foods" }]}
        purchasesHistory={[]}
        editingOrder={{
          purchaseNo: "",
          purchaseDate: "2026-11-27",
          supplierId: 1,
          supplierName: "Myanmar Foods",
          ids: [101, 102],
          freightTotal: 0,
          items: [
            {
              id: "row-1",
              productId: 11,
              name: "Sunflower Oil 1L",
              skuCode: "STK1",
              unitsPerBox: 12,
              boxes: 1,
              pieces: 0,
              pricePerBox: 24000,
              pricePerPiece: 2000,
              mfgDate: "",
              expDate: "",
            },
          ],
        }}
        onCancel={vi.fn()}
        onCompleted={vi.fn()}
        onRefreshData={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Save Stock In Changes" }));

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith("error", "Insufficient validation on item");
    });
    expect(callOrder).toEqual(["create"]);
  });

  it("hides Pcs input for BOX-only products and hides Boxes input for PIECE-only products", async () => {
    const user = userEvent.setup();
    renderWithToast(
      <GroceryDesktopStockIn
        session={TEST_SESSION}
        branchId="branch-1"
        products={[
          { id: 21, name: "Ness", sku_code: "STK21", units_per_box: 1, unit_mode: "BOX" },
          { id: 22, name: "Candy", sku_code: "STK22", units_per_box: 1, unit_mode: "PIECE" },
        ]}
        inventory={[]}
        categories={[]}
        suppliers={[{ id: 1, name: "Myanmar Foods" }]}
        purchasesHistory={[]}
        onCancel={vi.fn()}
        onCompleted={vi.fn()}
        onRefreshData={vi.fn()}
      />,
    );

    await user.click(screen.getAllByRole("button", { name: /Add Product/i })[0]);
    const searchInput = screen.getByPlaceholderText(/Search product by name or code/i);
    await user.type(searchInput, "Ness");
    await user.click(screen.getByText("Ness"));
    expect(screen.getByText("(Box Only)")).toBeInTheDocument();
    expect(screen.getByText("Box Cost (MMK)")).toBeInTheDocument();
    expect(screen.queryByText("Pc Cost (MMK)")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear" }));
    await user.type(searchInput, "Candy");
    await user.click(screen.getByText("Candy"));
    expect(screen.getByText("(Pcs Only)")).toBeInTheDocument();
    expect(screen.getByText("Pc Cost (MMK)")).toBeInTheDocument();
    expect(screen.queryByText("Box Cost (MMK)")).not.toBeInTheDocument();
  });

  it("edits an existing order item via the table Edit button and modal", async () => {
    const user = userEvent.setup();
    renderWithToast(
      <GroceryDesktopStockIn
        session={TEST_SESSION}
        branchId="branch-1"
        products={BASE_PRODUCTS}
        inventory={BASE_INVENTORY}
        categories={[]}
        suppliers={[{ id: 1, name: "Myanmar Foods" }]}
        purchasesHistory={[]}
        editingOrder={{
          purchaseNo: "IN-20261128-001",
          purchaseDate: "2026-11-28",
          supplierId: 1,
          supplierName: "Myanmar Foods",
          ids: [101],
          freightTotal: 0,
          items: [
            {
              id: "row-1",
              productId: 11,
              name: "Sunflower Oil 1L",
              skuCode: "STK1",
              unitsPerBox: 12,
              boxes: 1,
              pieces: 0,
              pricePerBox: 24000,
              pricePerPiece: 2000,
              mfgDate: "",
              expDate: "",
            },
          ],
        }}
        onCancel={vi.fn()}
        onCompleted={vi.fn()}
        onRefreshData={vi.fn()}
      />,
    );

    expect(screen.getByRole("table")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit Sunflower Oil 1L" }));

    const boxesInput = screen
      .getByText("Boxes")
      .parentElement?.querySelector("input") as HTMLInputElement;
    await user.clear(boxesInput);
    await user.type(boxesInput, "3");
    await user.click(screen.getByRole("button", { name: "Save Item" }));

    expect(screen.getAllByText("72,000 MMK").length).toBeGreaterThan(0);
  });
});
