// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React, { useState } from "react";
import { cleanup, render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MobileNavProvider,
  useMobileBackEntry,
  useMobileNav,
} from "./useMobileNavigation";

function Harness({
  onShellPopFallback,
}: {
  onShellPopFallback: () => void;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const nav = useMobileNav();

  useMobileBackEntry(drawerOpen, () => setDrawerOpen(false), "detail-drawer");
  useMobileBackEntry(lightboxOpen, () => setLightboxOpen(false), "lightbox");

  React.useEffect(() => {
    const onPop = () => {
      if (!nav?.handlePopState()) {
        onShellPopFallback();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [nav, onShellPopFallback]);

  return (
    <div>
      <button type="button" onClick={() => setDrawerOpen(true)}>
        Open Drawer
      </button>
      {drawerOpen && (
        <div>
          <span>Drawer Visible</span>
          <button type="button" onClick={() => setLightboxOpen(true)}>
            Open Lightbox
          </button>
          <button type="button" onClick={() => setDrawerOpen(false)}>
            Close Drawer
          </button>
        </div>
      )}
      {lightboxOpen && (
        <div>
          <span>Lightbox Visible</span>
          <button type="button" onClick={() => setLightboxOpen(false)}>
            Close Lightbox
          </button>
        </div>
      )}
      <button type="button" onClick={() => nav?.triggerBack()}>
        Header Back
      </button>
    </div>
  );
}

afterEach(() => cleanup());

describe("useMobileNavigation", () => {
  it("pops nested overlays in LIFO order on popstate before falling back to shell", async () => {
    const user = userEvent.setup();
    const onFallback = vi.fn();

    render(
      <MobileNavProvider>
        <Harness onShellPopFallback={onFallback} />
      </MobileNavProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Open Drawer" }));
    expect(screen.getByText("Drawer Visible")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open Lightbox" }));
    expect(screen.getByText("Lightbox Visible")).toBeInTheDocument();

    // First popstate closes Lightbox, keeps Drawer open
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.queryByText("Lightbox Visible")).not.toBeInTheDocument();
    expect(screen.getByText("Drawer Visible")).toBeInTheDocument();
    expect(onFallback).not.toHaveBeenCalled();

    // Second popstate closes Drawer
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.queryByText("Drawer Visible")).not.toBeInTheDocument();
    expect(onFallback).not.toHaveBeenCalled();

    // Third popstate (stack empty) delegates to shell fallback
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it("supports triggerBack() from header back button and UI close without double-popping", async () => {
    const user = userEvent.setup();
    const onFallback = vi.fn();

    render(
      <MobileNavProvider>
        <Harness onShellPopFallback={onFallback} />
      </MobileNavProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Open Drawer" }));
    await user.click(screen.getByRole("button", { name: "Open Lightbox" }));

    await user.click(screen.getByRole("button", { name: "Header Back" }));
    expect(screen.queryByText("Lightbox Visible")).not.toBeInTheDocument();
    expect(screen.getByText("Drawer Visible")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close Drawer" }));
    expect(screen.queryByText("Drawer Visible")).not.toBeInTheDocument();
  });
});
