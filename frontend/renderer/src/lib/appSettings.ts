import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Session } from "@renderer/lib/auth";
import { apiBaseUrl } from "@renderer/lib/auth";
import { applyTheme, cacheTheme, type ThemeMode } from "@renderer/lib/theme";
import {
  fetchJson,
  invalidateEverything,
  queryClient,
} from "@renderer/lib/queryClient";

// The Branch Health Score's dimension weights are stored and updated as a whole set,
// since a weight only has meaning relative to the other four.
interface BranchHealthWeights {
  sales: number;
  profit: number;
  inventory: number;
  customer: number;
  data_quality: number;
}

interface PurchasingBufferMonths {
  a: number;
  b: number;
  c: number;
}

export interface AppSettings {
  stock_forward_fallback_window_days: number;
  purchase_lookback_window_days: number;
  stock_lookback_window_days: number;
  theme: ThemeMode;
  sale_warning_window_days: number;
  purchase_warning_window_days: number;
  sale_list_window_days: number;
  purchase_list_window_days: number;
  show_buying_price_source: boolean;
  daily_check_cutoff_time: string;
  branch_health_weights: BranchHealthWeights;
  purchasing_buffer_months: PurchasingBufferMonths;
  // Today's MMK rate for each non-MMK currency the wholesale screens deal in — MMK per
  // 1 unit of that currency, e.g. { THB: "120.000000000000" }. Only prefills a new
  // foreign-currency order/voucher line or receiving cost; a saved line keeps its own
  // rate forever (see app/services/wholesale/currency.py). Values are decimal strings,
  // not numbers, so a precise rate survives the round trip exactly.
  today_exchange_rates: Record<string, string>;
}

// Business-wide preferences (theme, check/list windows, column visibility, pricing
// windows) — one shared value in the `app_settings` table for every account and every
// device, rather than each device keeping its own in localStorage. GET is open to any
// signed-in account so everyone's UI reflects the shared choice; only an admin account
// can change general settings. Wholesale management can update today's exchange rates
// through its deliberately narrow endpoint (enforced server-side too).
export function useAppSettings(session: Session | null): {
  settings: AppSettings | null;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  updateTodayExchangeRates: (
    rates: Record<string, string>,
  ) => Promise<AppSettings>;
} {
  const userId = session?.user.id ?? null;

  const settingsQuery = useQuery({
    queryKey: ["app-settings", userId],
    queryFn: ({ signal }) => fetchJson<AppSettings>("/api/settings", session!, signal),
    enabled: Boolean(session),
    staleTime: 24 * 60 * 60 * 1000,
  });
  const settings = settingsQuery.data ?? null;

  useEffect(() => {
    if (settings) {
      applyTheme(settings.theme);
      cacheTheme(settings.theme);
    }
  }, [settings]);

  useEffect(() => {
    if (session) return;
    let publicCancelled = false;
    fetch(`${apiBaseUrl}/api/settings/theme`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { theme: ThemeMode } | null) => {
        if (publicCancelled || !body) return;
        applyTheme(body.theme);
        cacheTheme(body.theme);
      })
      .catch(() => {});
    return () => {
      publicCancelled = true;
    };
  }, [session]);

  async function updateSettings(
    patch: Partial<AppSettings>,
  ): Promise<AppSettings> {
    if (!session) throw new Error("Not signed in");
    const response = await fetch(`${apiBaseUrl}/api/settings`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(patch),
    });
    if (!response.ok) throw new Error("Request failed");
    const body: AppSettings = await response.json();
    queryClient.setQueryData(["app-settings", userId], body);
    applyTheme(body.theme);
    cacheTheme(body.theme);
    if (Object.keys(patch).some((key) => key !== "theme"))
      invalidateEverything();
    return body;
  }

  async function updateTodayExchangeRates(
    rates: Record<string, string>,
  ): Promise<AppSettings> {
    if (!session) throw new Error("Not signed in");
    const response = await fetch(
      `${apiBaseUrl}/api/settings/today-exchange-rates`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ today_exchange_rates: rates }),
      },
    );
    if (!response.ok) throw new Error("Request failed");
    const body: AppSettings = await response.json();
    queryClient.setQueryData(["app-settings", userId], body);
    return body;
  }

  return { settings, updateSettings, updateTodayExchangeRates };
}
