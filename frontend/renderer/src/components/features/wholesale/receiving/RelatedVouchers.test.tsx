// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ReceivingAllocationPage } from "./ReceivingAllocationPage";
import { TEST_SESSION } from "../../grocery/groceryTestUtils";

vi.mock("./ReceivingAllocationTable", () => ({
  ReceivingAllocationTable: () => null,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: () => ({
    data: [
      {
        stock_code: "A1",
        description: "Sandal",
        sources: [
          {
            received_on: "2026-12-02",
            unmatched_pairs: 0,
            allocations: [
              { voucher_id: "v1", voucher_no: "VCH-001", quantity_pairs: 6 },
              { voucher_id: "v1", voucher_no: "VCH-001", quantity_pairs: 6 },
            ],
          },
          {
            received_on: "2026-12-03",
            unmatched_pairs: 0,
            allocations: [
              { voucher_id: "v2", voucher_no: "VCH-002", quantity_pairs: 6 },
            ],
          },
        ],
      },
      {
        stock_code: "B1",
        description: "Shoe",
        sources: [
          {
            received_on: "2026-12-02",
            unmatched_pairs: 6,
            allocations: [],
          },
        ],
      },
    ],
    isLoading: false,
    isError: false,
  }),
}));

afterEach(cleanup);

it("deduplicates vouchers, opens the exact voucher, and follows date and product filters", () => {
  const open = vi.fn();
  render(
    <ReceivingAllocationPage
      session={TEST_SESSION}
      gate="WestMall"
      onBack={vi.fn()}
      onOpenVoucher={open}
    />,
  );
  const region = within(
    screen.getByRole("region", { name: "Related supplier vouchers" }),
  );
  expect(region.getByText("Related vouchers · 2")).toBeInTheDocument();
  fireEvent.click(
    region.getByRole("button", { name: "Open supplier voucher VCH-001" }),
  );
  expect(open).toHaveBeenCalledWith("v1");

  fireEvent.change(screen.getByLabelText("Filter by date"), {
    target: { value: "date" },
  });
  fireEvent.change(screen.getByLabelText("Selected date"), {
    target: { value: "2026-12-02" },
  });
  expect(region.getByText("Related vouchers · 1")).toBeInTheDocument();
  expect(region.queryByText("VCH-002")).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Search products"), {
    target: { value: "B1" },
  });
  expect(region.getByText("Related vouchers · 0")).toBeInTheDocument();
});
