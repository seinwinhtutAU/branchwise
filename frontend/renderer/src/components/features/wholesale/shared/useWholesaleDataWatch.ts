import { useEffect, useRef } from "react";
import { type Session, apiBaseUrl } from "@renderer/lib/auth";
import { queryClient } from "@renderer/lib/queryClient";
import { invalidateWholesale } from "./queryKeys";

const WHOLESALE_VERSION_KEY = "branchwise:wholesale-version";
const WHOLESALE_POLL_MS = 60 * 1000;
const FOCUS_COOLDOWN_MS = 2000;

const localWriteListeners = new Set<() => void>();

/** Notify active data watchers that a local write succeeded so they resync the version token without re-invalidating. */
export function notifyWholesaleLocalWrite(): void {
  localWriteListeners.forEach((listener) => listener());
}

function loadVersionToken(): string | null {
  try {
    return localStorage.getItem(WHOLESALE_VERSION_KEY);
  } catch {
    return null;
  }
}

function storeVersionToken(token: string): void {
  try {
    localStorage.setItem(WHOLESALE_VERSION_KEY, token);
  } catch {
    // Ignore storage issues
  }
}

export function clearWholesaleVersionToken(): void {
  try {
    localStorage.removeItem(WHOLESALE_VERSION_KEY);
  } catch {
    // Ignore storage issues
  }
}

/** Refresh cached wholesale data when another account or backend transaction modifies records. */
export function useWholesaleDataWatch(session: Session | null): void {
  const seen = useRef<string | null>(loadVersionToken());
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const userId = session?.user.id ?? null;

  useEffect(() => {
    const active = sessionRef.current;
    if (!active) {
      seen.current = null;
      return;
    }
    let cancelled = false;
    let inFlight = false;
    let lastCheckedAt = 0;

    async function check(resyncOnly = false): Promise<void> {
      const current = sessionRef.current;
      if (!current || inFlight) return;
      if (!resyncOnly && Date.now() - lastCheckedAt < FOCUS_COOLDOWN_MS) return;
      inFlight = true;
      try {
        const response = await fetch(
          `${apiBaseUrl}/api/wholesale/monitoring/data-version`,
          {
            headers: { Authorization: `Bearer ${current.access_token}` },
          },
        );
        if (!response.ok || cancelled) return;
        const { version } = (await response.json()) as { version: string };
        if (cancelled) return;
        lastCheckedAt = Date.now();
        if (!resyncOnly && seen.current !== null && seen.current !== version) {
          void invalidateWholesale(queryClient);
        }
        seen.current = version;
        storeVersionToken(version);
      } catch {
        // Try again on next tick
      } finally {
        inFlight = false;
      }
    }

    const onLocalWrite = (): void => {
      void check(true);
    };
    localWriteListeners.add(onLocalWrite);

    void check();
    const timer = setInterval(() => {
      if (document.hidden) return;
      void check();
    }, WHOLESALE_POLL_MS);

    const onFocus = (): void => void check();
    window.addEventListener("focus", onFocus);
    const onVisibilityChange = (): void => {
      if (!document.hidden) void check();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      localWriteListeners.delete(onLocalWrite);
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, Boolean(session)]);
}
