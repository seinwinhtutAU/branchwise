// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { GroceryDesktopManageOther } from "./GroceryDesktopManageOther";
import {
  TEST_API_BASE_URL,
  TEST_SESSION,
  createDeferred,
  renderWithToast,
} from "./groceryTestUtils";

const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/grocery/products/archived`, () =>
    HttpResponse.json([]),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

describe("GroceryDesktopManageOther", () => {
  it("adds a payment method with JSON Content-Type, disables controls while submitting, and refreshes meta", async () => {
    const user = userEvent.setup();
    const deferred = createDeferred<Response>();
    let capturedContentType: string | null = null;
    let capturedBody: unknown = null;

    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/payment-methods`, async ({ request }) => {
        capturedContentType = request.headers.get("content-type");
        capturedBody = await request.json();
        return deferred.promise;
      }),
    );

    const onRefreshData = vi.fn().mockResolvedValue(undefined);
    const { showToast } = renderWithToast(
      <GroceryDesktopManageOther
        session={TEST_SESSION}
        branchId="branch-1"
        categories={[]}
        suppliers={[]}
        paymentMethods={[{ id: 1, name: "Cash", code: "cash", is_active: true }]}
        products={[]}
        onRefreshData={onRefreshData}
      />,
    );

    const input = screen.getByPlaceholderText("New payment method (e.g. KBZPay, WavePay...)");
    await user.type(input, "  KBZPay  ");

    const addBtn = screen.getByRole("button", { name: "Add Payment Method" });
    await user.click(addBtn);

    await waitFor(() => {
      expect(addBtn).toBeDisabled();
    });

    deferred.resolve(
      HttpResponse.json({ id: 2, name: "KBZPay", code: "kbzpay", is_active: true }, { status: 201 }),
    );

    await waitFor(() => {
      expect(onRefreshData).toHaveBeenCalledWith("meta");
    });

    expect(capturedContentType).toContain("application/json");
    expect(capturedBody).toEqual({ name: "KBZPay" });
    expect(showToast).toHaveBeenCalledWith("success", "Payment method added.");
  });

  it("extracts structured detail.message on duplicate category error instead of [object Object]", async () => {
    const user = userEvent.setup();
    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/categories`, () =>
        HttpResponse.json(
          {
            detail: {
              code: "DUPLICATE_CATEGORY",
              message: "Category 'Beverages' already exists",
            },
          },
          { status: 400 },
        ),
      ),
    );

    const onRefreshData = vi.fn();
    const { showToast } = renderWithToast(
      <GroceryDesktopManageOther
        session={TEST_SESSION}
        branchId="branch-1"
        categories={[{ id: 1, name: "Beverages" }]}
        suppliers={[]}
        paymentMethods={[]}
        products={[]}
        onRefreshData={onRefreshData}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Categories/i }));
    await user.type(
      screen.getByPlaceholderText("New category (e.g. Beverages, Snacks...)"),
      "Beverages",
    );
    await user.click(screen.getByRole("button", { name: "Add Category" }));

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith(
        "error",
        "Category 'Beverages' already exists",
      );
    });
    expect(onRefreshData).not.toHaveBeenCalled();
  });

  it("extracts FastAPI 422 validation list errors when adding a supplier", async () => {
    const user = userEvent.setup();
    server.use(
      http.post(`${TEST_API_BASE_URL}/api/grocery/suppliers`, () =>
        HttpResponse.json(
          {
            detail: [
              {
                loc: ["body", "name"],
                msg: "String should have at most 120 characters",
                type: "string_too_long",
              },
            ],
          },
          { status: 422 },
        ),
      ),
    );

    const { showToast } = renderWithToast(
      <GroceryDesktopManageOther
        session={TEST_SESSION}
        branchId="branch-1"
        categories={[]}
        suppliers={[]}
        paymentMethods={[]}
        products={[]}
        onRefreshData={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Suppliers/i }));
    await user.type(screen.getByPlaceholderText("New supplier name..."), "Very Long Supplier");
    await user.click(screen.getByRole("button", { name: "Add Supplier" }));

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith(
        "error",
        "String should have at most 120 characters",
      );
    });
  });
});
