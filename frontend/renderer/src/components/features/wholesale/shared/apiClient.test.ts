import { afterEach, describe, expect, it, vi } from "vitest";
import { apiBaseUrl, type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { describeDetail } from "./apiClient";

const fakeSession = { access_token: "test-token" } as Session;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("describeDetail", () => {
  it("keeps a sentence the server wrote", () => {
    expect(describeDetail("Supplier voucher not found", "x")).toBe(
      "Supplier voucher not found",
    );
  });

  it("preserves actionable messages containing resolution steps", () => {
    const msg =
      "Cannot delete voucher. Resolution: Delete recorded supplier payments first.";
    expect(describeDetail(msg, "x")).toBe(msg);
  });

  it("humanizes raw lifecycle action-not-allowed messages", () => {
    const msg =
      "Action 'edit' is not allowed for customer order in 'fulfilled' status. Resolution: Reverse delivered goods first.";
    expect(describeDetail(msg, "x")).toBe(
      "This action is not available in the current status. Please refresh the page.",
    );
  });

  it("turns a validation list into readable text, once per message", () => {
    const detail = [
      {
        loc: ["body", "lines", 0, "exchange_rate"],
        msg: "Input should be greater than 0",
      },
      {
        loc: ["body", "lines", 1, "exchange_rate"],
        msg: "Input should be greater than 0",
      },
    ];
    expect(describeDetail(detail, "x")).toBe(
      "exchange rate: Input should be greater than 0",
    );
  });

  it("falls back when there is nothing readable", () => {
    expect(describeDetail([{}], "Request failed: 422")).toBe(
      "Request failed: 422",
    );
    expect(describeDetail(undefined, "Request failed: 500")).toBe(
      "Request failed: 500",
    );
  });
});

describe("fetchJson", () => {
  it("prepends apiBaseUrl for relative API paths", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ ok: true }],
    });
    vi.stubGlobal("fetch", fetchMock);

    await fetchJson("/api/wholesale/customers/payments", fakeSession);

    expect(fetchMock).toHaveBeenCalledWith(
      `${apiBaseUrl}/api/wholesale/customers/payments`,
      {
        headers: { Authorization: "Bearer test-token" },
      },
    );
  });

  it("keeps already-qualified URLs unchanged", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await fetchJson("https://example.test/data", fakeSession);

    expect(fetchMock).toHaveBeenCalledWith("https://example.test/data", {
      headers: { Authorization: "Bearer test-token" },
    });
  });
});
