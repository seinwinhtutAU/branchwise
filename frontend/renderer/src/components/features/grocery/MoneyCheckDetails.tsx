import React, { useState } from "react";
import {
  formatMMK,
  formatMoneyDiffStatus,
  getMoneyDiffTone,
  getToneTextClass,
  type MoneyCheckSummary,
} from "./groceryDomainMath";
import {
  BanknotesIcon,
  SmartphoneIcon,
  ScaleIcon,
  ChevronDownIcon,
} from "./mobile/mobileIcons";

export interface CashVoucherEntry {
  sale_no: string;
  paid_amount: number;
  total_amount?: number;
}

interface MoneyCheckDetailsProps {
  summary: MoneyCheckSummary;
  cashVouchers: CashVoucherEntry[];
  isMy: boolean;
  defaultSectionsOpen?: boolean;
  layout?: "stacked" | "grid";
  onOpenMoney?: () => void;
}

export function MoneyCheckDetails({
  summary,
  cashVouchers,
  isMy,
  defaultSectionsOpen = true,
  layout = "stacked",
  onOpenMoney,
}: MoneyCheckDetailsProps): React.JSX.Element {
  const [showVouchersList, setShowVouchersList] = useState(false);

  const cashTone = getMoneyDiffTone(summary.cashDiff, false);
  const digitalTone = getMoneyDiffTone(summary.onlineDiff, false);
  const netTone = getMoneyDiffTone(summary.netDiff, false);

  const cashSection = (
    <details
      className={
        layout === "grid"
          ? "group/cash p-3.5 rounded-xl border border-border bg-bg-base shadow-2xs"
          : "group/cash py-2.5"
      }
      open={defaultSectionsOpen}
    >
      <summary className="flex items-center justify-between cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden hover:opacity-85 transition-opacity">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
            <BanknotesIcon className="w-3.5 h-3.5" />
          </div>
          <span className="text-xs font-bold text-text-primary">
            {isMy ? "ငွေသား ကွာခြားချက်" : "Cash Difference"}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className={`text-xs font-bold font-mono whitespace-nowrap ${getToneTextClass(cashTone)}`}
          >
            {formatMoneyDiffStatus(summary.cashDiff, false, isMy)}
          </span>
          <ChevronDownIcon className="w-3.5 h-3.5 text-text-muted transition-transform group-open/cash:rotate-180 shrink-0" />
        </div>
      </summary>

      <div
        className={
          layout === "grid"
            ? "pt-2.5 mt-2 border-t border-border/80 space-y-2"
            : "pt-2.5 pb-1 pl-8 pr-1 space-y-2"
        }
      >
        <div className="space-y-1.5 text-xs text-text-muted font-mono">
          <div className="flex justify-between items-center">
            <span>{isMy ? "မနက်ဖွင့် အစငွေ" : "Starting Cash"}</span>
            <span className="text-text-primary font-medium">
              +{formatMMK(summary.startingCash)}
            </span>
          </div>

          <div className="flex justify-between items-center">
            <span className="flex items-center gap-1.5">
              <span>
                {isMy ? "POS အရောင်းငွေသား" : "POS Cash Sales"} ({cashVouchers.length})
              </span>
              {cashVouchers.length > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setShowVouchersList((prev) => !prev);
                  }}
                  className="text-xs text-blue-600 underline font-sans"
                >
                  {showVouchersList ? (isMy ? "ခေါက်မည်" : "Hide") : isMy ? "ကြည့်မည်" : "View"}
                </button>
              )}
            </span>
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
              +{formatMMK(summary.systemCashSales)}
            </span>
          </div>

          {showVouchersList && cashVouchers.length > 0 && (
            <div className="bg-bg-subtle p-2 rounded-xl space-y-1 text-xs">
              <div className="flex justify-between text-text-muted font-sans font-bold text-[11px]">
                <span>{isMy ? "အချိန် / ဘောင်ချာ" : "Voucher"}</span>
                <span>{isMy ? "ပမာဏ" : "Amount"}</span>
              </div>
              {cashVouchers.map((v) => (
                <div key={v.sale_no} className="flex justify-between text-text-secondary">
                  <span>{v.sale_no}</span>
                  <span>{formatMMK(v.paid_amount)}</span>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-between items-center">
            <span>{isMy ? "အံဆွဲထဲမှ အသုံးစရိတ်" : "Drawer Cash Expenses"}</span>
            <span className="text-rose-500 font-medium">
              −{formatMMK(summary.cashExpenses)}
            </span>
          </div>
        </div>

        <div className="border-t border-border/60 pt-1.5 space-y-1 text-xs font-mono">
          <div className="flex justify-between items-center">
            <span className="font-bold text-text-primary">
              {isMy ? "အံဆွဲထဲရှိရမည့်ငွေ" : "Expected in Drawer"}
            </span>
            <span className="font-black text-text-primary">
              {formatMMK(summary.expectedCash)}
            </span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-text-muted">
              {isMy ? "လက်တွေ့ ရေတွက်ရရှိငွေ" : "Actual Counted"}
            </span>
            <span className="font-bold text-text-primary">
              {formatMMK(summary.actualCash)}
            </span>
          </div>
        </div>
      </div>
    </details>
  );

  const digitalSection = (
    <details
      className={
        layout === "grid"
          ? "group/digital p-3.5 rounded-xl border border-border bg-bg-base shadow-2xs"
          : "group/digital py-2.5"
      }
      open={defaultSectionsOpen}
    >
      <summary className="flex items-center justify-between cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden hover:opacity-85 transition-opacity">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0">
            <SmartphoneIcon className="w-3.5 h-3.5" />
          </div>
          <span className="text-xs font-bold text-text-primary">
            {isMy ? "အွန်လိုင်းငွေ ကွာခြားချက်" : "Digital Difference"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`text-xs font-bold font-mono whitespace-nowrap ${getToneTextClass(digitalTone)}`}
          >
            {formatMoneyDiffStatus(summary.onlineDiff, false, isMy)}
          </span>
          {onOpenMoney && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onOpenMoney();
              }}
              className="text-[11px] text-brand hover:underline font-semibold"
            >
              {isMy ? "ငွေစာရင်းတွင် ကြည့်ရှု ↗" : "Open in Money ↗"}
            </button>
          )}
          <ChevronDownIcon className="w-3.5 h-3.5 text-text-muted transition-transform group-open/digital:rotate-180 shrink-0" />
        </div>
      </summary>

      <div
        className={
          layout === "grid"
            ? "pt-2.5 mt-2 border-t border-border/80 space-y-2"
            : "pt-2.5 pb-1 pl-8 pr-1 space-y-2"
        }
      >
        <div className="space-y-2 text-xs font-mono">
          {summary.methodRows.length === 0 ? (
            <div className="text-text-muted font-sans italic text-[11px]">
              {isMy ? "အွန်လိုင်းငွေစာရင်း မရှိပါ" : "No digital payment methods recorded"}
            </div>
          ) : (
            summary.methodRows.map((row) => {
              const rowTone = getMoneyDiffTone(row.diff, false);
              return (
                <div key={row.method} className="flex justify-between items-start gap-2">
                  <div className="flex flex-col">
                    <span className="font-medium text-text-primary">{row.method}</span>
                    <span className="text-[11px] text-text-muted font-sans">
                      POS: {formatMMK(row.posSales)}
                      {row.expenses > 0 ? ` · Exp: −${formatMMK(row.expenses)}` : ""}
                    </span>
                  </div>
                  <div className="text-right">
                    <div className="font-bold text-text-primary font-mono">
                      {formatMMK(row.counted)}
                    </div>
                    <div className={`text-[11px] font-bold mt-0.5 font-mono ${getToneTextClass(rowTone)}`}>
                      {formatMoneyDiffStatus(row.diff, false, isMy)}
                    </div>
                  </div>
                </div>
              );
            })
          )}

          <div className="flex justify-between items-center pt-1.5 border-t border-border/40 text-text-muted">
            <span>{isMy ? "အွန်လိုင်း အသုံးစရိတ်" : "Digital Expenses"}</span>
            <span className="text-rose-500 font-medium">
              −{formatMMK(summary.onlineExpenses)}
            </span>
          </div>
        </div>

        <div className="border-t border-border/60 pt-1.5 space-y-1 text-xs font-mono">
          <div className="flex justify-between items-center">
            <span className="font-bold text-text-primary">
              {isMy ? "အွန်လိုင်း ရရှိရမည့်ငွေ" : "Expected Digital"}
            </span>
            <span className="font-black text-text-primary">
              {formatMMK(summary.expectedOnline)}
            </span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-text-muted">
              {isMy ? "လက်တွေ့ အွန်လိုင်းရငွေ" : "Actual Digital"}
            </span>
            <span className="font-bold text-text-primary">
              {formatMMK(summary.actualOnline)}
            </span>
          </div>
        </div>
      </div>
    </details>
  );

  const totalSection = (
    <div
      className={
        layout === "grid"
          ? "md:col-span-2 px-3.5 py-2.5 rounded-xl border border-border bg-bg-base flex items-center justify-between"
          : "py-2.5 flex items-center justify-between"
      }
    >
      <div className="flex items-center gap-2">
        <div className="w-6 h-6 rounded-lg bg-brand/10 flex items-center justify-center text-brand shrink-0">
          <ScaleIcon className="w-3.5 h-3.5" />
        </div>
        <span className="text-xs font-bold text-text-primary">
          {isMy ? "စုစုပေါင်း ကွာခြားချက်" : "Total Difference"}
        </span>
      </div>
      <span
        className={`text-xs font-bold font-mono whitespace-nowrap ${getToneTextClass(netTone)}`}
      >
        {formatMoneyDiffStatus(summary.netDiff, false, isMy)}
      </span>
    </div>
  );

  if (layout === "grid") {
    return (
      <div className="pt-3 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        {cashSection}
        {digitalSection}
        {totalSection}
      </div>
    );
  }

  return (
    <div className="divide-y divide-border/60">
      {cashSection}
      {digitalSection}
      {totalSection}
    </div>
  );
}
