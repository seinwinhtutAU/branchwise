// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@renderer/lib/toast";
import { VoucherPhotosButton } from "./VoucherPhotosButton";

describe("VoucherPhotosButton", () => {
  it("renders button with count badge and triggers onClick", () => {
    const onClick = vi.fn();
    render(
      <ToastProvider>
        <VoucherPhotosButton
          count={3}
          coverUrl="https://example.com/cover.jpg"
          onClick={onClick}
        />
      </ToastProvider>,
    );
    expect(screen.getByText("Voucher photos")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Voucher photos/i }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
