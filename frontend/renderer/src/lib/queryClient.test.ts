// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchJson } from "./queryClient";
import type { Session } from "./auth";

const TEST_SESSION: Session = {
  access_token: "tok-123",
  session: "sess-123",
  user: { id: "u1", email: "u1@example.com", name: "Tester" },
};

describe("fetchJson in-flight deduplication", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shares a single network fetch for concurrent identical GET requests and fetches fresh after completion", async () => {
    let resolveFetch!: (value: Response) => void;
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const p1 = fetchJson<{ ok: number }>("/api/wholesale/suppliers?page_size=2000", TEST_SESSION);
    const p2 = fetchJson<{ ok: number }>("/api/wholesale/suppliers?page_size=2000", TEST_SESSION);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(
      new Response(JSON.stringify({ ok: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ ok: 1 });
    expect(r2).toEqual({ ok: 1 });

    // Once completed, a subsequent call fires a fresh fetch
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: 2 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const r3 = await fetchJson<{ ok: number }>("/api/wholesale/suppliers?page_size=2000", TEST_SESSION);
    expect(r3).toEqual({ ok: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
