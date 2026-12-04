export interface ConcurrencyLimiter {
  run<T>(task: () => Promise<T>): Promise<T>;
}

/**
 * Limit how many async tasks execute simultaneously, preserving FIFO order.
 * Useful for capping parallel per-branch HTTP fan-out against single-worker APIs.
 */
export function createConcurrencyLimiter(
  maxConcurrent: number,
): ConcurrencyLimiter {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let active = 0;
  const queue: Array<() => void> = [];

  const release = (): void => {
    active = Math.max(0, active - 1);
    const wake = queue.shift();
    if (wake) wake();
  };

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (active >= limit) {
        await new Promise<void>((resolve) => {
          queue.push(resolve);
        });
      }
      active += 1;
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}
