// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  GroceryDesktopPos,
  type PosCartItem,
  type PosInventoryItem,
  type PosProductMeta,
} from "./GroceryDesktopPos";

afterEach(() => {
  cleanup();
});

const PRODUCTS: PosProductMeta[] = [
  {
    id: 1,
    name: "Royal Tea Mix",
    category_id: 1,
    category_name: "Beverages",
    sku_code: "STK1",
    units_per_box: 12,
    selling_price_box: 48000,
    selling_price_piece: 4200,
  },
  {
    id: 2,
    name: "Oreo Pack",
    category_id: 2,
    category_name: "Snacks",
    sku_code: "STK2",
    units_per_box: 1,
    selling_price_box: 0,
    selling_price_piece: 1800,
  },
];

const INV_MAP = new Map<number, PosInventoryItem>([
  [1, { product_id: 1, boxes_in_stock: 5, pieces_in_stock: 3, expire_date: null }],
  [2, { product_id: 2, boxes_in_stock: 0, pieces_in_stock: 0, expire_date: null }],
]);

describe("GroceryDesktopPos", () => {
  it("supports Grid/List toggle, SKU Enter-to-add, and inline quantity input without window.prompt", async () => {
    const user = userEvent.setup();
    const promptSpy = vi.spyOn(window, "prompt").mockImplementation(() => null);

    function Harness() {
      const [cart, setCart] = useState<PosCartItem[]>([]);
      const subtotal = cart.reduce(
        (sum, c) => sum + c.boxes_sold * c.price_per_box + c.pieces_sold * c.price_per_piece,
        0,
      );
      return (
        <GroceryDesktopPos
          products={PRODUCTS}
          categories={[{ id: 1, name: "Beverages" }, { id: 2, name: "Snacks" }]}
          paymentMethods={[{ id: 1, name: "Cash", code: "cash", is_active: true }]}
          invMap={INV_MAP}
          cart={cart}
          cartTotals={{
            subtotal,
            discountAmount: 0,
            totalBill: subtotal,
            totalPieces: 0,
            paid: subtotal,
            debt: 0,
          }}
          nextSaleId={1}
          editingPosSaleOrderNo={null}
          customerName=""
          onCustomerNameChange={() => {}}
          selectedPaymentMethod="Cash"
          onSelectPaymentMethod={() => {}}
          onOpenAddPaymentModal={() => {}}
          paidAmountStr=""
          onPaidAmountChange={() => {}}
          onSetExactCash={() => {}}
          posDiscountVal={0}
          onPosDiscountValChange={() => {}}
          posDiscountMode="amount"
          onPosDiscountModeChange={() => {}}
          posSlipPhotos={[]}
          uploadingPosSlip={false}
          onUploadPosSlipPhotos={() => {}}
          onRemovePosSlipPhoto={() => {}}
          onOpenLightbox={() => {}}
          onOpenProductPhotoModal={() => {}}
          onAddToCart={(p, type) => {
            setCart((prev) => {
              const idx = prev.findIndex((i) => i.product_id === p.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = {
                  ...next[idx],
                  boxes_sold: type === "box" ? next[idx].boxes_sold + 1 : next[idx].boxes_sold,
                  pieces_sold: type === "piece" ? next[idx].pieces_sold + 1 : next[idx].pieces_sold,
                };
                return next;
              }
              return [
                ...prev,
                {
                  product_id: p.id,
                  product_name: p.name,
                  category_name: p.category_name,
                  pieces_per_box: p.units_per_box,
                  boxes_sold: type === "box" ? 1 : 0,
                  pieces_sold: type === "piece" ? 1 : 0,
                  price_per_box: p.selling_price_box,
                  price_per_piece: p.selling_price_piece,
                  in_stock_pieces: 63,
                },
              ];
            });
          }}
          onUpdateCartQty={(id, field, delta) => {
            setCart((prev) =>
              prev
                .map((i) => (i.product_id === id ? { ...i, [field]: Math.max(0, i[field] + delta) } : i))
                .filter((i) => i.boxes_sold > 0 || i.pieces_sold > 0),
            );
          }}
          onSetCartQty={(id, field, raw) => {
            const val = parseInt(raw.replace(/\D/g, "") || "0", 10);
            setCart((prev) => prev.map((i) => (i.product_id === id ? { ...i, [field]: val } : i)));
          }}
          onRemoveCartItem={(id) => setCart((prev) => prev.filter((i) => i.product_id !== id))}
          onClearCart={() => setCart([])}
          onCheckout={() => {}}
          submitting={false}
          lang="en"
        />
      );
    }

    render(<Harness />);

    // Full unit labels used instead of b/p abbreviations
    expect(screen.getByText(/5 Box, 3 Pc/)).toBeInTheDocument();

    // Scan SKU STK1 + Enter adds 1 piece and clears search
    const searchInput = screen.getByPlaceholderText(/Scan barcode/i) as HTMLInputElement;
    await user.type(searchInput, "STK1{Enter}");
    expect(searchInput.value).toBe("");
    expect(screen.getByText("1 Pc")).toBeInTheDocument();

    // Edit piece quantity inline without window.prompt
    const pieceQtyInput = screen.getByLabelText("Royal Tea Mix Pc quantity") as HTMLInputElement;
    await user.clear(pieceQtyInput);
    await user.type(pieceQtyInput, "3");
    expect(Number(pieceQtyInput.value)).toBe(3);
    await user.click(screen.getByLabelText("Increase Royal Tea Mix pieces"));
    expect(Number(pieceQtyInput.value)).toBe(4);
    expect(promptSpy).not.toHaveBeenCalled();

    promptSpy.mockRestore();
  });

  it("renders Burmese labels and keeps customer name optional without debt error", () => {
    render(
      <GroceryDesktopPos
        products={PRODUCTS}
        categories={[]}
        paymentMethods={[{ id: 1, name: "Cash", code: "cash", is_active: true }]}
        invMap={INV_MAP}
        cart={[
          {
            product_id: 1,
            product_name: "Royal Tea Mix",
            category_name: "Beverages",
            pieces_per_box: 12,
            boxes_sold: 1,
            pieces_sold: 0,
            price_per_box: 48000,
            price_per_piece: 4200,
            in_stock_pieces: 63,
          },
        ]}
        cartTotals={{
          subtotal: 48000,
          discountAmount: 0,
          totalBill: 48000,
          totalPieces: 12,
          paid: 48000,
          debt: 0,
        }}
        nextSaleId={2}
        editingPosSaleOrderNo={null}
        customerName=""
        onCustomerNameChange={() => {}}
        selectedPaymentMethod="Cash"
        onSelectPaymentMethod={() => {}}
        onOpenAddPaymentModal={() => {}}
        paidAmountStr="48000"
        onPaidAmountChange={() => {}}
        onSetExactCash={() => {}}
        posDiscountVal={0}
        onPosDiscountValChange={() => {}}
        posDiscountMode="amount"
        onPosDiscountModeChange={() => {}}
        posSlipPhotos={[]}
        uploadingPosSlip={false}
        onUploadPosSlipPhotos={() => {}}
        onRemovePosSlipPhoto={() => {}}
        onOpenLightbox={() => {}}
        onOpenProductPhotoModal={() => {}}
        onAddToCart={() => {}}
        onUpdateCartQty={() => {}}
        onSetCartQty={() => {}}
        onRemoveCartItem={() => {}}
        onClearCart={() => {}}
        onCheckout={() => {}}
        submitting={false}
        lang="my"
      />,
    );

    expect(screen.getByText("အရောင်း")).toBeInTheDocument();
    expect(screen.getByLabelText("ဝယ်သူအမည်")).toBeInTheDocument();
  });

  it("shows inline error on Received when amount is less than total, exceeds total, is negative, or is invalid (never prompting Customer Name)", () => {
    const baseProps = {
      products: PRODUCTS,
      categories: [],
      paymentMethods: [{ id: 1, name: "Cash", code: "cash", is_active: true }],
      invMap: INV_MAP,
      cart: [
        {
          product_id: 1,
          product_name: "Royal Tea Mix",
          category_name: "Beverages",
          pieces_per_box: 12,
          boxes_sold: 1,
          pieces_sold: 0,
          price_per_box: 48000,
          price_per_piece: 4200,
          in_stock_pieces: 63,
        },
      ],
      cartTotals: {
        subtotal: 48000,
        discountAmount: 0,
        totalBill: 48000,
        totalPieces: 12,
        paid: 48000,
        debt: 0,
      },
      nextSaleId: 2,
      editingPosSaleOrderNo: null,
      customerName: "",
      onCustomerNameChange: () => {},
      selectedPaymentMethod: "Cash",
      onSelectPaymentMethod: () => {},
      onOpenAddPaymentModal: () => {},
      onPaidAmountChange: () => {},
      onSetExactCash: () => {},
      posDiscountVal: 0,
      onPosDiscountValChange: () => {},
      posDiscountMode: "amount" as const,
      onPosDiscountModeChange: () => {},
      posSlipPhotos: [],
      uploadingPosSlip: false,
      onUploadPosSlipPhotos: () => {},
      onRemovePosSlipPhoto: () => {},
      onOpenLightbox: () => {},
      onOpenProductPhotoModal: () => {},
      onAddToCart: () => {},
      onUpdateCartQty: () => {},
      onSetCartQty: () => {},
      onRemoveCartItem: () => {},
      onClearCart: () => {},
      onCheckout: () => {},
      submitting: false,
      lang: "en" as const,
    };

    const { rerender } = render(<GroceryDesktopPos {...baseProps} paidAmountStr="50000" />);
    expect(screen.getByText(/Received amount cannot exceed total/)).toBeInTheDocument();
    expect(screen.queryByText(/Change/i)).not.toBeInTheDocument();

    rerender(<GroceryDesktopPos {...baseProps} paidAmountStr="40000" />);
    expect(screen.getByText(/Received amount is less than total/)).toBeInTheDocument();
    expect(screen.queryByText(/Customer name is required/i)).not.toBeInTheDocument();

    rerender(<GroceryDesktopPos {...baseProps} paidAmountStr="-500" />);
    expect(screen.getByText("Received amount cannot be negative")).toBeInTheDocument();

    rerender(<GroceryDesktopPos {...baseProps} paidAmountStr="abc" />);
    expect(screen.getByText("Enter a valid number for received amount")).toBeInTheDocument();
  });
});
