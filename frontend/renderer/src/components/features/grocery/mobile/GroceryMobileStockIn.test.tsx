// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { GroceryMobileStockIn } from "./GroceryMobileStockIn";
import {
  TEST_API_BASE_URL,
  TEST_SESSION,
  renderWithToast,
} from "../groceryTestUtils";

const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/grocery/next-stock-code`, () =>
    HttpResponse.json({ next_code: "STK30" }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  server.resetHandlers();
});
afterAll(() => server.close());

const PRODUCTS = [
  {
    id: 11,
    name: "Tea Pack",
    sku_code: "STK1",
    category: "Beverages",
    units_per_box: 12,
    box_selling_price: 15000,
    selling_price_per_piece: 1300,
  },
];

describe("GroceryMobileStockIn", () => {
  it("preserves in-progress edits when products prop refreshes and sends JSON Content-Type + intact items on batch PUT", async () => {
    const user = userEvent.setup();
    let capturedContentType: string | null = null;
    let capturedBody: any = null;

    server.use(
      http.put(
        `${TEST_API_BASE_URL}/api/grocery/purchases/batch/IN-20261127-001`,
        async ({ request }) => {
          capturedContentType = request.headers.get("content-type");
          capturedBody = await request.json();
          return HttpResponse.json({ ok: true, purchase_order_no: "IN-20261127-001" });
        },
      ),
    );

    const editingOrder = {
      purchaseNo: "IN-20261127-001",
      hasRealOrderNo: true,
      supplier: "Golden Lion",
      date: "2026-11-27",
      freightTotal: 1500,
      images: [],
      items: [
        {
          id: 101,
          product_id: 11,
          product_name: "Tea Pack",
          sku_code: "STK1",
          pieces_per_box: 12,
          boxes_qty: 2,
          pieces_qty: 1,
          price_per_box: 12000,
          price_per_piece: 1000,
          manufacture_date: "",
          expire_date: "",
        },
      ],
    };

    const onStockInCompleted = vi.fn().mockResolvedValue(undefined);
    const { rerender, showToast } = renderWithToast(
      <GroceryMobileStockIn
        session={TEST_SESSION}
        branchId="branch-1"
        products={PRODUCTS}
        inventory={[]}
        categories={[]}
        suppliers={[{ id: 1, name: "Golden Lion" }]}
        purchasesHistory={[]}
        lang="en"
        editingOrder={editingOrder}
        onStockInCompleted={onStockInCompleted}
      />,
    );

    const shippingInput = screen
      .getAllByText("Shipping Cost")[0]
      .parentElement?.querySelector("input") as HTMLInputElement;
    expect(shippingInput.value).toBe("1500");

    await user.clear(shippingInput);
    await user.type(shippingInput, "2500");
    expect(shippingInput.value).toBe("2500");

    // Simulate background parent data refresh with a new products array identity
    rerender(
      <GroceryMobileStockIn
        session={TEST_SESSION}
        branchId="branch-1"
        products={[...PRODUCTS, { id: 99, name: "Coffee Mix", sku_code: "STK2", units_per_box: 10 }]}
        inventory={[]}
        categories={[]}
        suppliers={[{ id: 1, name: "Golden Lion" }]}
        purchasesHistory={[]}
        lang="en"
        editingOrder={editingOrder}
        onStockInCompleted={onStockInCompleted}
      />,
    );

    // Uncontrolled by prop refresh: edits stay intact
    expect(
      (screen.getAllByText("Shipping Cost")[0].parentElement?.querySelector("input") as HTMLInputElement)
        .value,
    ).toBe("2500");

    await user.click(screen.getByRole("button", { name: /Save Changes/i }));

    await waitFor(() => {
      expect(onStockInCompleted).toHaveBeenCalledWith("purchases");
    });
    expect(capturedContentType).toContain("application/json");
    expect(capturedBody?.freight_total).toBe(2500);
    expect(capturedBody?.items).toEqual([
      {
        product_id: 11,
        boxes_qty: 2,
        pieces_qty: 1,
        price_per_box: 12000,
        price_per_piece: 1000,
        manufacture_date: null,
        expire_date: null,
      },
    ]);
    expect(showToast).not.toHaveBeenCalledWith("error", expect.anything());
  });

  it("creates an inline supplier via + New and reuses its returned id on batch submit without duplicate POST", async () => {
    const user = userEvent.setup();
    let supplierPostCount = 0;
    let submittedBatch: any = null;

    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/suppliers`, async ({ request }) => {
        supplierPostCount += 1;
        await request.json();
        return HttpResponse.json({ id: 9, name: "Silver Star" }, { status: 201 });
      }),
      http.post(`${TEST_API_BASE_URL}/api/grocery/purchases/batch`, async ({ request }) => {
        submittedBatch = await request.json();
        return HttpResponse.json({ ok: true, purchase_order_no: "P261127-0001" }, { status: 201 });
      }),
    );

    const onRefreshData = vi.fn().mockResolvedValue(undefined);
    const onStockInCompleted = vi.fn().mockResolvedValue(undefined);
    // Notice suppliers prop stays at initial list (simulating async meta refresh still in flight)
    renderWithToast(
      <GroceryMobileStockIn
        session={TEST_SESSION}
        branchId="branch-1"
        products={PRODUCTS}
        inventory={[]}
        categories={[]}
        suppliers={[{ id: 1, name: "Golden Lion" }]}
        purchasesHistory={[]}
        lang="en"
        onRefreshData={onRefreshData}
        onStockInCompleted={onStockInCompleted}
      />,
    );

    await user.click(screen.getByRole("button", { name: "+ New" }));
    await user.type(screen.getByPlaceholderText("e.g. Golden Lion Trading..."), "Silver Star");
    await user.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(onRefreshData).toHaveBeenCalledWith("meta");
    });

    // Add a product item via Page 2 and submit immediately while suppliers prop still lacks Silver Star
    await user.click(screen.getByRole("button", { name: /Add Product/i }));
    await user.type(screen.getByPlaceholderText("Search product name or code..."), "Tea");
    await user.click(screen.getByText("Tea Pack"));
    expect((screen.getByLabelText("Increase boxes").previousElementSibling as HTMLInputElement).value).toBe("0");
    expect((screen.getByLabelText("Increase pieces").previousElementSibling as HTMLInputElement).value).toBe("0");
    expect(screen.queryByText("Please enter buying price")).not.toBeInTheDocument();
    await user.click(screen.getByLabelText("Increase boxes"));
    expect(screen.getByText("Please enter buying price")).toBeInTheDocument();
    const buyBoxInput = screen
      .getByText(/Buying Price \/ Box/i)
      .closest("div")
      ?.querySelector("input") as HTMLInputElement;
    expect(buyBoxInput.value).toBe("");
    await user.type(buyBoxInput, "12000");
    expect(screen.queryByText("Please enter buying price")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Add to Stock In/i }));
    await user.click(screen.getByRole("button", { name: /Confirm Stock In/i }));

    await waitFor(() => {
      expect(onStockInCompleted).toHaveBeenCalledWith("purchases");
    });
    expect(supplierPostCount).toBe(1);
    expect(submittedBatch?.supplier_id).toBe(9);
    expect(submittedBatch?.items).toHaveLength(1);
  });

  it("clears selectedSupplier on Clear so selecting another supplier never reuses a stale id", async () => {
    const user = userEvent.setup();
    let submittedBatch: any = null;

    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/suppliers`, () =>
        HttpResponse.json({ id: 9, name: "Silver Star" }, { status: 201 }),
      ),
      http.post(`${TEST_API_BASE_URL}/api/grocery/purchases/batch`, async ({ request }) => {
        submittedBatch = await request.json();
        return HttpResponse.json({ ok: true, purchase_order_no: "P261127-0002" }, { status: 201 });
      }),
    );

    const onStockInCompleted = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <GroceryMobileStockIn
        session={TEST_SESSION}
        branchId="branch-1"
        products={PRODUCTS}
        inventory={[]}
        categories={[]}
        suppliers={[{ id: 1, name: "Golden Lion" }]}
        purchasesHistory={[]}
        lang="en"
        onStockInCompleted={onStockInCompleted}
      />,
    );

    // 1. Create Silver Star (id: 9), then Clear the entire order
    await user.click(screen.getByRole("button", { name: "+ New" }));
    await user.type(screen.getByPlaceholderText("e.g. Golden Lion Trading..."), "Silver Star");
    await user.click(screen.getByRole("button", { name: "Create" }));

    await user.click(screen.getByRole("button", { name: /Clear/i }));

    // 2. Select Golden Lion (id: 1), verify no auto-fill, require buying price, and submit selling prices + item shipping
    await user.selectOptions(screen.getByRole("combobox"), "Golden Lion");
    await user.click(screen.getByRole("button", { name: /Add Product/i }));
    await user.type(screen.getByPlaceholderText("Search product name or code..."), "Tea");
    await user.click(screen.getByText("Tea Pack"));
    await user.click(screen.getByLabelText("Increase boxes"));

    const buyBoxInput = screen
      .getByText(/Buying Price \/ Box/i)
      .closest("div")
      ?.querySelector("input") as HTMLInputElement;
    const sellBoxInput = screen
      .getByText("Selling Price / Box")
      .parentElement?.querySelector("input") as HTMLInputElement;
    const sellPcInput = screen
      .getByText("Selling Price / Pc")
      .parentElement?.querySelector("input") as HTMLInputElement;
    const itemShipInput = screen
      .getByText("Shipping Cost (This Product)")
      .closest("section")
      ?.querySelector("input") as HTMLInputElement;

    expect(buyBoxInput.value).toBe("");
    expect(sellBoxInput.value).toBe("");
    expect(sellPcInput.value).toBe("");

    await user.type(buyBoxInput, "12000");
    await user.type(sellBoxInput, "16500");
    await user.type(sellPcInput, "1500");
    await user.type(itemShipInput, "1200");

    await user.click(screen.getByRole("button", { name: /Add to Stock In/i }));
    await user.click(screen.getByRole("button", { name: /Confirm Stock In/i }));

    await waitFor(() => {
      expect(onStockInCompleted).toHaveBeenCalledWith("purchases");
    });
    expect(submittedBatch?.supplier_id).toBe(1);
    expect(submittedBatch?.freight_total).toBe(1200);
    expect(submittedBatch?.items?.[0]).toMatchObject({
      product_id: 11,
      boxes_qty: 1,
      pieces_qty: 0,
      price_per_box: 12000,
      freight_portion: 1200,
      selling_price_box: 16500,
      selling_price_piece: 1500,
    });
  });
});
