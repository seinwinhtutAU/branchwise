import React from "react";
import { render, type RenderResult } from "@testing-library/react";
import { vi } from "vitest";
import type { Session } from "@renderer/lib/auth";
import { ToastContext, type ShowToast } from "@renderer/lib/useToast";

export const TEST_API_BASE_URL = "http://127.0.0.1:8000";

export const TEST_SESSION: Session = {
  access_token: "test-jwt-token",
  session: "test-session",
  user: {
    id: "user-1",
    email: "tester@example.com",
    name: "Grocery Tester",
  },
};

export function renderWithToast(
  ui: React.ReactElement,
): RenderResult & { showToast: ReturnType<typeof vi.fn<ShowToast>> } {
  const showToast = vi.fn<ShowToast>();
  const wrap = (node: React.ReactElement) => (
    <ToastContext.Provider value={showToast}>{node}</ToastContext.Provider>
  );
  const result = render(wrap(ui));
  return {
    ...result,
    rerender: (nextUi: React.ReactNode) => result.rerender(wrap(nextUi as React.ReactElement)),
    showToast,
  };
}

export function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
