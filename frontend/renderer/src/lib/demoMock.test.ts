// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("demo sessions", () => {
  const realFetch = vi.fn(async () => new Response("real"));

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    realFetch.mockClear();
    window.fetch = realFetch as typeof fetch;
  });

  it("keeps normal requests on the real backend and isolates demo requests", async () => {
    const { startDemoSession } = await import("./demoMock");
    await window.fetch("https://backend.test/api/me");
    expect(realFetch).toHaveBeenCalledTimes(1);

    startDemoSession("downtown@branchwise.dev");
    const user = await (await window.fetch("https://backend.test/api/me")).json();
    expect(user.email).toBe("downtown@branchwise.dev");
    await window.fetch("https://backend.test/api/unknown", { method: "POST" });
    expect(realFetch).toHaveBeenCalledTimes(1);

    await window.fetch("https://backend.test/api/auth/logout", { method: "POST" });
    await window.fetch("https://backend.test/api/me");
    expect(realFetch).toHaveBeenCalledTimes(2);
  });

  it("restores the selected demo identity after a reload", async () => {
    const { startDemoSession } = await import("./demoMock");
    startDemoSession("central@branchwise.dev");
    vi.resetModules();
    window.fetch = realFetch as typeof fetch;
    await import("./demoMock");
    const user = await (await window.fetch("https://backend.test/api/me")).json();
    expect(user.email).toBe("central@branchwise.dev");
    expect(realFetch).not.toHaveBeenCalled();
  });

  it("serves the dashboard, retail records and demo user contracts", async () => {
    const { startDemoSession } = await import("./demoMock");
    startDemoSession("admin@branchwise.app");
    const get = async (path: string) => (await window.fetch(`https://backend.test/api/${path}`)).json();
    const summary = await get("dashboard/all-summary");
    expect(summary.kpis.net_revenue).toBeGreaterThan(0);
    expect(summary.monthly_trend).toHaveLength(4);
    const overview = await get("data-overview");
    expect(overview.rows.length).toBeGreaterThan(0);
    expect(overview.total).toBe(overview.rows.length);
    expect((await get("users")).map((user: { email: string }) => user.email)).toContain("admin@branchwise.app");
    const write = await window.fetch("https://backend.test/api/users", { method: "POST" });
    expect(write.status).toBe(403);
    expect(realFetch).not.toHaveBeenCalled();
  });
});
