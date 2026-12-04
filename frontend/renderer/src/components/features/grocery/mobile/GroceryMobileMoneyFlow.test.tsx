// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { GroceryMobileMoneyFlow } from "./GroceryMobileMoneyFlow";
import {
  TEST_API_BASE_URL,
  TEST_SESSION,
  renderWithToast,
} from "../groceryTestUtils";

const TODAY = "2026-11-27";

const server = setupServer(
  http.get(`${TEST_API_BASE_URL}/api/grocery/closings/preview`, () =>
    HttpResponse.json({
      closing_date: TODAY,
      opening_cash: 0,
      cash_sales_net: 50000,
      cash_expenses: 5000,
      cash_purchases: 0,
      expected_cash_in_drawer: 45000,
      system_online_by_method: {},
    }),
  ),
  http.get(`${TEST_API_BASE_URL}/api/grocery/daily-closings`, () =>
    HttpResponse.json([]),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  server.resetHandlers();
});
afterAll(() => server.close());

describe("GroceryMobileMoneyFlow", () => {
  it("preserves a desktop-created expense category when editing and notifies money refresh", async () => {
    const user = userEvent.setup();
    let putPayload: any = null;

    server.use(
      http.get(`${TEST_API_BASE_URL}/api/grocery/general-costs`, () =>
        HttpResponse.json([
          {
            id: 55,
            cost_date: TODAY,
            category: "Utilities",
            description: "Electric bill",
            amount: 15000,
            payment_method: "Cash",
            image_urls: ["https://cdn.example.com/bill.jpg"],
          },
        ]),
      ),
      http.put(`${TEST_API_BASE_URL}/api/grocery/general-costs/55`, async ({ request }) => {
        putPayload = await request.json();
        return HttpResponse.json({
          id: 55,
          cost_date: TODAY,
          category: "Utilities",
          description: "Electric bill revised",
          amount: 16000,
          payment_method: "Cash",
          image_urls: ["https://cdn.example.com/bill.jpg"],
        });
      }),
    );

    const onRefreshData = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <GroceryMobileMoneyFlow
        session={TEST_SESSION}
        branchId="branch-1"
        lang="en"
        sales={[]}
        paymentMethods={["Cash", "KBZPay"]}
        initialDate={TODAY}
        onRefreshData={onRefreshData}
      />,
    );

    // Expand Expenses section and click Edit on Electric bill
    await user.click(screen.getByText("Expenses"));
    await waitFor(() => {
      expect(screen.getByText("Electric bill")).toBeInTheDocument();
    });

    await user.click(screen.getByTitle("Edit"));

    const descInput = screen.getByPlaceholderText("e.g. Lunch for staff, cleaning supplies...");
    await user.clear(descInput);
    await user.type(descInput, "Electric bill revised");

    await user.click(screen.getByRole("button", { name: /Update Expense/i }));

    await waitFor(() => {
      expect(onRefreshData).toHaveBeenCalledWith("money");
    });

    expect(putPayload).toMatchObject({
      category: "Utilities",
      description: "Electric bill revised",
    });
  });

  it("resets stale expPhotos when recording a new expense after editing an expense with photos", async () => {
    const user = userEvent.setup();
    let postPayload: any = null;

    server.use(
      http.get(`${TEST_API_BASE_URL}/api/grocery/general-costs`, () =>
        HttpResponse.json([
          {
            id: 55,
            cost_date: TODAY,
            category: "Utilities",
            description: "Electric bill",
            amount: 15000,
            payment_method: "Cash",
            image_urls: ["https://cdn.example.com/stale-bill.jpg"],
          },
        ]),
      ),
      http.post(`${TEST_API_BASE_URL}/api/grocery/general-costs`, async ({ request }) => {
        postPayload = await request.json();
        return HttpResponse.json(
          {
            id: 56,
            cost_date: TODAY,
            category: "Other",
            description: "Ice bags",
            amount: 3000,
            payment_method: "Cash",
            image_urls: [],
          },
          { status: 201 },
        );
      }),
    );

    renderWithToast(
      <GroceryMobileMoneyFlow
        session={TEST_SESSION}
        branchId="branch-1"
        lang="en"
        sales={[]}
        paymentMethods={["Cash", "KBZPay"]}
        initialDate={TODAY}
        onRefreshData={vi.fn()}
      />,
    );

    await user.click(screen.getByText("Expenses"));
    await waitFor(() => {
      expect(screen.getByTitle("Edit")).toBeInTheDocument();
    });

    // Open Edit modal first (loads stale-bill.jpg), then close via Close button
    await user.click(screen.getByTitle("Edit"));
    await user.click(screen.getByTitle("Close"));

    // Now click "+ Record New Expense"
    await user.click(screen.getByRole("button", { name: /\+ Record New Expense/i }));

    const amtInput = screen
      .getByText("Expense Amount (MMK) *")
      .parentElement?.querySelector("input") as HTMLInputElement;
    await user.type(amtInput, "3000");

    const descInput = screen.getByPlaceholderText("e.g. Lunch for staff, cleaning supplies...");
    await user.type(descInput, "Ice bags");

    await user.click(screen.getByRole("button", { name: /Save Expense/i }));

    await waitFor(() => {
      expect(postPayload).not.toBeNull();
    });

    expect(postPayload.image_urls).toEqual([]);
    expect(postPayload.description).toBe("Ice bags");
    expect(postPayload.amount).toBe(3000);
  });
});
