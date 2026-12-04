import React, { useEffect, useState } from "react";
import type { Session } from "@renderer/lib/auth";
import type { AppSettings } from "@renderer/lib/appSettings";
import { useToast } from "@renderer/lib/useToast";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { Card, CardHeader } from "@renderer/components/ui/Card";
import { Input } from "@renderer/components/ui/Input";
import { PageHeader } from "@renderer/components/ui/PageHeader";
import { Skeleton } from "@renderer/components/ui/Skeleton";
import { FOREIGN_CURRENCIES } from "@renderer/components/features/wholesale/shared/currency";
import {
  WholesaleLogisticsSettings,
  type LogisticsSectionId,
} from "./WholesaleLogisticsSettings";

const OTHER_LIST_TABS: ReadonlyArray<{
  id: LogisticsSectionId;
  label: string;
}> = [
  { id: "places", label: "Places" },
  { id: "product-groups", label: "Product groups" },
  { id: "carriers", label: "Carriers" },
  { id: "colors", label: "Colors" },
];

/** Precision-preserving string rate field so wholesale orders and vouchers keep exact decimals. */
function RateField({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  value: string | undefined;
  disabled: boolean;
  onCommit: (value: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => {
    setDraft(value ?? "");
  }, [value]);

  function commit(): void {
    const trimmed = draft.trim();
    const parsed = Number(trimmed);
    if (trimmed !== "" && Number.isFinite(parsed) && parsed > 0) {
      if (trimmed !== value) onCommit(trimmed);
    } else {
      setDraft(value ?? "");
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium text-text-secondary">{label}</span>
      <div className="flex items-center gap-2">
        <span className="whitespace-nowrap text-sm font-semibold text-text-primary">
          1 {label} =
        </span>
        <div className="w-36">
          <Input
            type="text"
            inputMode="decimal"
            value={draft}
            disabled={disabled}
            placeholder="0"
            onChange={(e) => setDraft(e.target.value.replace(/[^0-9.]/g, ""))}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            className="text-right font-mono"
          />
        </div>
        <span className="whitespace-nowrap text-sm font-semibold text-text-primary">
          MMK
        </span>
      </div>
    </div>
  );
}

export function WholesaleOtherPage({
  session,
  settings,
  onUpdateTodayExchangeRates,
}: {
  session: Session;
  canManageAdvancedSettings: boolean;
  settings: AppSettings | null;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  onUpdateTodayExchangeRates: (
    rates: Record<string, string>,
  ) => Promise<AppSettings>;
}): React.JSX.Element {
  const showToast = useToast();
  const [savingKeys, setSavingKeys] = useState<Set<string>>(new Set());
  const [activeListTab, setActiveListTab] =
    useState<LogisticsSectionId>("places");

  async function saveExchangeRate(code: string, rate: string): Promise<void> {
    if (!settings) return;
    setSavingKeys((prev) => new Set(prev).add("today_exchange_rates"));
    try {
      await onUpdateTodayExchangeRates({
        ...settings.today_exchange_rates,
        [code]: rate,
      });
      showToast("success", `${code} rate updated.`);
    } catch {
      showToast("error", `Could not update the ${code} rate.`);
    } finally {
      setSavingKeys((prev) => {
        const next = new Set(prev);
        next.delete("today_exchange_rates");
        return next;
      });
    }
  }

  return (
    <div className="flex flex-col gap-5 px-1.5 sm:px-2.5 lg:px-3">
      <PageHeader
        title="Setup & Rates"
        subtitle="Daily exchange rates, warehouses, receiving gates, product groups, carriers, and colors."
      />

      <Card>
        <CardHeader title="Exchange rates" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {FOREIGN_CURRENCIES.map((code) => (
            <div key={code}>
              {!settings ? (
                <Skeleton className="h-10 w-full" />
              ) : (
                <RateField
                  label={code}
                  value={settings.today_exchange_rates[code]}
                  disabled={savingKeys.has("today_exchange_rates")}
                  onCommit={(rate) => void saveExchangeRate(code, rate)}
                />
              )}
            </div>
          ))}
        </div>
      </Card>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Wholesale reference lists"
            className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border bg-bg-subtle p-0.5"
          >
            {OTHER_LIST_TABS.map((tab) => {
              const isCurrent = activeListTab === tab.id;
              return (
                <Button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isCurrent}
                  size="sm"
                  variant={isCurrent ? "primary" : "ghost"}
                  onClick={() => setActiveListTab(tab.id)}
                  className={cn(
                    "h-7 rounded-md px-3 text-xs font-semibold",
                    !isCurrent && "text-text-secondary hover:bg-bg-base",
                  )}
                >
                  {tab.label}
                </Button>
              );
            })}
          </div>
        </div>

        <WholesaleLogisticsSettings
          session={session}
          activeSection={activeListTab}
        />
      </section>
    </div>
  );
}

export default WholesaleOtherPage;
