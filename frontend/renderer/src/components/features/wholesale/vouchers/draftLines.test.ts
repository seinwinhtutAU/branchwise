import { describe, expect, it } from "vitest";
import { EMPTY_LINE, type DraftLine } from "./types";
import { draftToVoucherLine, voucherLineToDraft } from "./voucherOrderUtils";
import { initialDraft } from "./NewPurchasePage";

describe("draft voucher rows and the voucher spreadsheet", () => {
  it("round-trips a drafted row and keeps the order links and inventory groups", () => {
    const draft: DraftLine = {
      ...EMPTY_LINE,
      row_id: "vl-new-1",
      stock_code: "A1001",
      display_stock_code: "A1001-ALT",
      description: "Men's sandal",
      inventory_groups: ["Man", "Lady"],
      color_breakdown: "black4s",
      buying_price: "900",
      for_order_lines: [{ order_line_id: "ol-1", quantity_pairs: 24 }],
    };
    const edited = draftToVoucherLine(draft, 0);
    expect(edited.quantity_pairs).toBe(24);
    expect(edited.display_stock_code).toBe("A1001-ALT");
    expect(edited.inventory_groups).toEqual(["Man", "Lady"]);
    expect(voucherLineToDraft(edited, [draft])).toEqual(draft);
  });

  it("gives a blank row a stable id", () => {
    const line = draftToVoucherLine({ ...EMPTY_LINE }, 1);
    expect(line.voucher_line_id).toBe("draft-1");
    expect(
      voucherLineToDraft(line, [{ ...EMPTY_LINE }, { ...EMPTY_LINE }])
        .buying_price,
    ).toBe("");
  });

  describe("initialDraft with prefill", () => {
    it("constructs initial draft from What to buy prefill lines and supplier", () => {
      const prefill = {
        supplier: "Golden Star",
        lines: [
          {
            stock_code: "P-100",
            quantity: 5,
            unit: "set",
            color_breakdown: "black3s,white2s",
            buying_price: 15000,
            for_order_lines: [{ order_line_id: "ord-1", quantity_pairs: 30 }],
          },
        ],
      };
      const draft = initialDraft(prefill);
      expect(draft.supplier).toBe("Golden Star");
      expect(draft.lines).toHaveLength(1);
      expect(draft.lines[0].stock_code).toBe("P-100");
      expect(draft.lines[0].color_breakdown).toBe("black3s,white2s");
      expect(draft.lines[0].buying_price).toBe("15000");
      expect(draft.lines[0].for_order_lines).toEqual([
        { order_line_id: "ord-1", quantity_pairs: 30 },
      ]);
    });

    it("merges duplicate stock codes in prefill lines", () => {
      const prefill = {
        lines: [
          {
            stock_code: "P-200",
            quantity: 2,
            unit: "set",
            color_breakdown: "red2s",
            buying_price: "12000",
            for_order_lines: [{ order_line_id: "ord-a", quantity_pairs: 12 }],
          },
          {
            stock_code: "P-200",
            quantity: 3,
            unit: "set",
            color_breakdown: "blue3s",
            buying_price: "12000",
            for_order_lines: [{ order_line_id: "ord-b", quantity_pairs: 18 }],
          },
        ],
      };
      const draft = initialDraft(prefill);
      expect(draft.lines).toHaveLength(1);
      expect(draft.lines[0].stock_code).toBe("P-200");
      expect(draft.lines[0].color_breakdown).toContain("red2s");
      expect(draft.lines[0].color_breakdown).toContain("blue3s");
      expect(draft.lines[0].for_order_lines).toHaveLength(2);
    });

    it("preserves display_stock_code from prefill lines and stockCode", () => {
      const prefill = {
        stockCode: "ALIAS-99",
        quantity: 12,
      };
      const draft = initialDraft(prefill);
      expect(draft.lines[0].display_stock_code).toBe("ALIAS-99");
    });

    it("returns empty line when prefill is undefined", () => {
      const draft = initialDraft(undefined);
      expect(draft.supplier).toBe("");
      expect(draft.lines).toHaveLength(1);
      expect(draft.lines[0].stock_code).toBe("");
    });
  });
});
