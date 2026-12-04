// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React from "react";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithToast, TEST_SESSION } from "../groceryTestUtils";
import { GroceryMobileShell } from "./GroceryMobileShell";

vi.mock("./GroceryMobileStockIn", () => ({
  GroceryMobileStockIn: ({ editingOrder }: { editingOrder: { purchaseNo: string; items: unknown[] } | null }) => (
    <div>Editing {editingOrder?.purchaseNo} ({editingOrder?.items.length} items)</div>
  ),
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Grocery mobile navigation", () => {
  it("opens the selected Stock In order without going back to history", async () => {
    window.history.replaceState(null, "", "#/grocery/mobile/history");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [
      { id: 1, purchase_order_no: "P-123", freight_total: 0 },
    ] }));
    const back = vi.spyOn(window.history, "back");
    const user = userEvent.setup();
    renderWithToast(<GroceryMobileShell session={TEST_SESSION} branchId="branch-1" branchName="Main" products={[]} suppliers={[]} categories={[]} paymentMethods={[]} inventory={[]} salesHistory={[]} purchasesHistory={[{ id: 1, product_id: 1, product_name: "Tea", purchase_order_no: "P-123", purchase_date: "2026-11-29", created_at: "2026-11-29T10:00:00Z", supplier_id: 1, supplier_name: "Supplier", boxes_qty: 1, pieces_qty: 0, pieces_per_box: 1, price_per_box: 100, total_landed_cost: 100 }]} lang="en" />);
    await user.click(screen.getAllByRole("button", { name: "Stock In" })[0]);
    await user.click(screen.getByText("P-123"));
    await user.click(screen.getByRole("button", { name: "Edit Stock In Order" }));
    expect(await screen.findByText("Editing P-123 (1 items)")).toBeInTheDocument();
    await waitFor(() => expect(window.location.hash).toBe("#/grocery/mobile/stockIn"));
    expect(back).not.toHaveBeenCalled();
  });

  it("keeps history open when the complete purchase cannot be loaded", async () => {
    window.history.replaceState(null, "", "#/grocery/mobile/history");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ detail: "Order needs review" }) }));
    const user = userEvent.setup();
    const { showToast } = renderWithToast(<GroceryMobileShell session={TEST_SESSION} branchId="branch-1" branchName="Main" products={[]} suppliers={[]} categories={[]} paymentMethods={[]} inventory={[]} salesHistory={[]} purchasesHistory={[{ id: 1, product_id: 1, product_name: "Tea", purchase_order_no: "P-123", purchase_date: "2026-11-29", created_at: "2026-11-29T10:00:00Z", supplier_id: 1, supplier_name: "Supplier", boxes_qty: 1, pieces_qty: 0, pieces_per_box: 1, price_per_box: 100, total_landed_cost: 100 }]} lang="en" />);
    await user.click(screen.getAllByRole("button", { name: "Stock In" })[0]);
    await user.click(screen.getByText("P-123"));
    await user.click(screen.getByRole("button", { name: "Edit Stock In Order" }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("error", "Order needs review"));
    expect(screen.getByRole("button", { name: "Edit Stock In Order" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/grocery/mobile/history");
  });
});
