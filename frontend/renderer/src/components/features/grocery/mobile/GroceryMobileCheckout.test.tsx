// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { GroceryMobileCheckout } from "./GroceryMobileCheckout";
import {
  TEST_API_BASE_URL,
  TEST_SESSION,
  renderWithToast,
} from "../groceryTestUtils";

const server = setupServer();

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
    selling_price_box: 12000,
    selling_price_piece: 1000,
  },
];

const INVENTORY = [
  {
    product_id: 11,
    boxes_in_stock: 10,
    pieces_in_stock: 0,
  },
];

describe("GroceryMobileCheckout", () => {
  it("preserves in-progress edits when products prop refreshes", async () => {
    const user = userEvent.setup();

    const editingOrder = {
      saleNo: "SL-20261127-001",
      customer: "U Ba",
      paymentMethod: "Cash",
      totalPaid: 10000,
      totalDiscount: 0,
      images: [],
      items: [
        {
          id: 201,
          product_id: 11,
          product_name: "Tea Pack",
          sku_code: "STK1",
          boxes_sold: 1,
          pieces_sold: 0,
          price_per_box: 12000,
          price_per_piece: 1000,
          units_per_box: 12,
        },
      ],
    };

    const { rerender } = renderWithToast(
      <GroceryMobileCheckout
        session={TEST_SESSION}
        branchId="branch-1"
        branchName="Main Branch"
        products={PRODUCTS}
        inventory={INVENTORY}
        paymentMethods={[{ id: 1, name: "Cash" }]}
        lang="en"
        editingOrder={editingOrder}
      />,
    );

    const customerInput = screen.getByPlaceholderText("Walk-in") as HTMLInputElement;
    expect(customerInput.value).toBe("U Ba");

    await user.clear(customerInput);
    await user.type(customerInput, "U Ba Revised");
    expect(customerInput.value).toBe("U Ba Revised");

    rerender(
      <GroceryMobileCheckout
        session={TEST_SESSION}
        branchId="branch-1"
        branchName="Main Branch"
        products={[...PRODUCTS, { id: 99, name: "Snack", sku_code: "STK9", units_per_box: 10, selling_price_box: 5000, selling_price_piece: 500 }]}
        inventory={INVENTORY}
        paymentMethods={[{ id: 1, name: "Cash" }]}
        lang="en"
        editingOrder={editingOrder}
      />,
    );

    expect((screen.getByPlaceholderText("Walk-in") as HTMLInputElement).value).toBe("U Ba Revised");
  });

  it("blocks underpaid Cash sale on Received (without prompting Customer Name) and completes on Exact Amount", async () => {
    const user = userEvent.setup();
    let salePayload: any = null;
    let postContentType: string | null = null;

    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/sales/batch`, async ({ request }) => {
        postContentType = request.headers.get("content-type");
        salePayload = await request.json();
        return HttpResponse.json(
          { sale_order_no: "SL-20261127-009", created_count: 1 },
          { status: 201 },
        );
      }),
    );

    const onSaleCompleted = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <GroceryMobileCheckout
        session={TEST_SESSION}
        branchId="branch-1"
        branchName="Main Branch"
        products={PRODUCTS}
        inventory={INVENTORY}
        paymentMethods={[{ id: 1, name: "Cash" }]}
        lang="en"
        onSaleCompleted={onSaleCompleted}
      />,
    );

    // Select Tea Pack -> Add to Order -> Checkout
    await user.click(screen.getByText("Tea Pack"));
    await user.click(screen.getByRole("button", { name: "Add to Order" }));
    await user.click(screen.getByRole("button", { name: /Checkout/i }));

    // Enter 5000 (< 12000) in Received -> shows Received error, never prompts Customer Name
    const receivedInput = screen.getByPlaceholderText("Enter received amount");
    await user.type(receivedInput, "5000");
    expect(screen.getByText(/Received amount is less than total/)).toBeInTheDocument();
    expect(screen.queryByText(/Customer name.*credit/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirm Order" }));
    expect(salePayload).toBeNull();

    // Tap Exact Amount and submit (Customer Name stays Walk-in)
    await user.click(screen.getByRole("button", { name: "Exact Amount" }));
    await user.click(screen.getByRole("button", { name: "Confirm Order" }));

    await waitFor(() => {
      expect(screen.getByText("RECEIPT")).toBeInTheDocument();
    });

    expect(postContentType).toContain("application/json");
    expect(salePayload?.items?.[0]?.paid_amount).toBe(12000);
    expect(salePayload?.customer_name).toBe("Walk-in");
    expect(onSaleCompleted).toHaveBeenCalledWith("sales");
  });

  it("uses create-before-delete when editing a legacy sale with hasRealOrderNo=false instead of PUT synthetic no", async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    let deletedPayload: any = null;

    server.use(
      http.put(`${TEST_API_BASE_URL}/api/grocery/sales/batch/*`, () => {
        calls.push("put-synthetic");
        return HttpResponse.json({ detail: "Order not found" }, { status: 404 });
      }),
      http.post(`${TEST_API_BASE_URL}/api/grocery/sales/batch`, () => {
        calls.push("post-create");
        return HttpResponse.json({ sale_order_no: "S261127-0010", sale_ids: [305] });
      }),
      http.post(`${TEST_API_BASE_URL}/api/grocery/sales/batch-delete`, async ({ request }) => {
        calls.push("post-delete");
        deletedPayload = await request.json();
        return HttpResponse.json({ deleted_count: 1 });
      }),
    );

    const onSaleCompleted = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <GroceryMobileCheckout
        session={TEST_SESSION}
        branchId="branch-1"
        branchName="Main Branch"
        products={PRODUCTS}
        inventory={INVENTORY}
        paymentMethods={[{ id: 1, name: "Cash" }]}
        lang="en"
        editingOrder={{
          saleNo: "S261127-0201",
          hasRealOrderNo: false,
          date: "2026-11-27",
          customer: "Ko Lin",
          paymentMethod: "Cash",
          totalPaid: 12000,
          totalDiscount: 0,
          images: ["https://cdn.example.com/slip-1.jpg"],
          items: [
            {
              id: 201,
              product_id: 11,
              product_name: "Tea Pack",
              sku_code: "STK1",
              sale_order_no: null,
              boxes_sold: 1,
              pieces_sold: 0,
              price_per_box: 12000,
              price_per_piece: 1000,
              units_per_box_snapshot: 12,
            },
          ],
        }}
        onSaleCompleted={onSaleCompleted}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(onSaleCompleted).toHaveBeenCalledWith("sales");
    });
    expect(calls).toEqual(["post-create", "post-delete"]);
    expect(deletedPayload).toEqual({ branch_id: "branch-1", ids: [201] });
  });

  it("clears Cash missing-amount error and restores Full placeholder when switching to non-Cash payment method", async () => {
    const user = userEvent.setup();

    renderWithToast(
      <GroceryMobileCheckout
        session={TEST_SESSION}
        branchId="branch-1"
        branchName="Main Branch"
        products={PRODUCTS}
        inventory={INVENTORY}
        paymentMethods={[{ id: 1, name: "Cash" }, { id: 2, name: "KBZPay" }]}
        lang="en"
      />,
    );

    await user.click(screen.getByText("Tea Pack"));
    await user.click(screen.getByRole("button", { name: "Add to Order" }));
    await user.click(screen.getByRole("button", { name: /Checkout/i }));

    // Trigger Cash missing-amount error
    await user.click(screen.getByRole("button", { name: "Confirm Order" }));
    expect(screen.getByText("Please enter received amount")).toBeInTheDocument();

    // Switch to KBZPay -> error clears & placeholder restores Full (12,000)
    await user.click(screen.getByRole("button", { name: "KBZPay" }));
    expect(screen.queryByText("Please enter received amount")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("Full (12,000)")).toBeInTheDocument();
  });

  it("warns and blocks checkout when received amount exceeds total (no Change concept)", async () => {
    const user = userEvent.setup();
    let submitted = false;

    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/sales/batch`, () => {
        submitted = true;
        return HttpResponse.json({ sale_order_no: "SL-20261127-010" }, { status: 201 });
      }),
    );

    renderWithToast(
      <GroceryMobileCheckout
        session={TEST_SESSION}
        branchId="branch-1"
        branchName="Main Branch"
        products={PRODUCTS}
        inventory={INVENTORY}
        paymentMethods={[{ id: 1, name: "Cash" }]}
        lang="en"
      />,
    );

    await user.click(screen.getByText("Tea Pack"));
    await user.click(screen.getByRole("button", { name: "Add to Order" }));
    await user.click(screen.getByRole("button", { name: /Checkout/i }));

    const receivedInput = screen.getByPlaceholderText("Enter received amount");
    await user.type(receivedInput, "15000");

    expect(screen.getByText(/Received amount cannot exceed total/)).toBeInTheDocument();
    expect(screen.queryByText(/Change/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirm Order" }));
    expect(submitted).toBe(false);
  });
});
