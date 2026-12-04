import { describe, expect, it } from "vitest";
import { createConcurrencyLimiter } from "./concurrency";

describe("createConcurrencyLimiter", () => {
  it("caps in-flight tasks and preserves FIFO start order", async () => {
    const limiter = createConcurrencyLimiter(3);
    let active = 0;
    let maxActive = 0;
    const started: number[] = [];

    const tasks = Array.from({ length: 10 }, (_, index) =>
      limiter.run(async () => {
        started.push(index);
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return index * 2;
      }),
    );

    const results = await Promise.all(tasks);
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(maxActive).toBe(3);
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(results).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18]);
  });

  it("releases slot when a task rejects so subsequent tasks continue", async () => {
    const limiter = createConcurrencyLimiter(1);
    const first = limiter.run(async () => {
      throw new Error("boom");
    });
    const second = limiter.run(async () => "ok");

    await expect(first).rejects.toThrow("boom");
    await expect(second).resolves.toBe("ok");
  });
});
