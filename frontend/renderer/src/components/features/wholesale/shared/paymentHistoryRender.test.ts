import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { ToastProvider } from "@renderer/lib/toast";
import { CustomerPaymentsList } from "../customers/CustomerPaymentsList";
import { SupplierHistoryList } from "../suppliers/SupplierHistoryList";

describe("payment history renderers", () => {
  it("renders date-grouped customer payment rows with daily total", () => {
    const queryClient = new QueryClient();
    const html = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          ToastProvider,
          null,
          React.createElement(CustomerPaymentsList, {
            payments: [
              {
                paymentId: "pay-1",
                paidOn: "2026-11-25",
                amount: 48000,
                currencyCode: "MMK",
                note: "KBZPay transfer",
              },
            ],
          }),
        ),
      ),
    );
    expect(html).toContain("25 Nov 2026");
    expect(html).toContain("48,000 MMK");
    expect(html).toContain("KBZPay transfer");
  });

  it("renders date-grouped supplier payments and transport costs", () => {
    const html = renderToStaticMarkup(
      React.createElement(SupplierHistoryList, {
        entries: [
          {
            id: "payment-1",
            date: "2026-11-04",
            voucherId: "v-1",
            voucherNo: "VCH-261104-0001",
            type: "Payment",
            details: "Factory wire",
            amount: 2427600,
          },
          {
            id: "cost-1",
            date: "2026-11-04",
            voucherId: "v-1",
            voucherNo: "VCH-261104-0001",
            type: "Transport cost",
            details: "Cargo fee",
            amount: 15000,
          },
        ],
      }),
    );
    expect(html).toContain("04 Nov 2026");
    expect(html).toContain("VCH-261104-0001");
    expect(html).toContain("2,442,600 MMK");
    expect(html).toContain("Factory wire");
    expect(html).toContain("Cargo fee");
  });
});
