import React, { useState } from "react";
import type { Profile } from "@renderer/components/features/types";
import { Card } from "@renderer/components/ui/Card";
import { LogOutIcon } from "@renderer/components/ui/icons";
import {
  CartIcon,
  PackageIcon,
  DollarIcon,
  HistoryIcon,
  ChartIcon,
  LayersIcon,
  SettingsIcon,
  ChevronRightIcon,
} from "./mobileIcons";

export type MobileTab =
  | "home"
  | "checkout"
  | "stockIn"
  | "inventory"
  | "moneyFlow"
  | "history"
  | "dashboard"
  | "manageOther";

interface GroceryMobileHomeProps {
  onSelectTab: (tab: MobileTab) => void;
  lang: "en" | "my";
  branchName?: string;
  todaySalesCount?: number;
  todaySalesTotal?: number;
  profile?: Profile | null;
  email?: string | null;
  onSignOut?: () => void;
}

function getInitials(name?: string | null, email?: string | null): string {
  const target = name?.trim() || email?.split("@")[0]?.trim() || "User";
  const words = target.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return target.slice(0, 2).toUpperCase();
}

function getRoleLabel(role?: string | null, isMy: boolean = false): string {
  if (!role) return isMy ? "အသုံးပြုသူ" : "Staff";
  switch (role) {
    case "grocery_user":
    case "grocery":
      return isMy ? "ကုန်စုံအရောင်း" : "Grocery User";
    case "admin":
      return "Admin";
    case "development":
      return "Developer";
    case "retail_management":
      return "Manager";
    case "retail":
      return "Retail";
    case "wholesale":
      return "Wholesale";
    default:
      return role;
  }
}

export function GroceryMobileHome({
  onSelectTab,
  lang,
  branchName,
  todaySalesCount = 0,
  todaySalesTotal = 0,
  profile,
  email,
  onSignOut,
}: GroceryMobileHomeProps): React.JSX.Element {
  const isMy = lang === "my";
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  const displayName = profile?.name?.trim() || (email ? email.split("@")[0] : "Grocery User");
  const displayEmail = profile?.email || email || "grocery@branchwise.app";
  const roleLabel = getRoleLabel(profile?.role, isMy);
  const initials = getInitials(displayName, displayEmail);

  return (
    <div className="p-4 pb-36 space-y-4 max-w-lg mx-auto">
      {/* Branch Header */}
      <div className="text-center pt-2 pb-1">
        <h1 className="text-2xl font-black text-text-primary tracking-tight">
          {branchName || "Demo Grocery"}
        </h1>
        <p className="text-xs font-medium text-text-muted mt-1">
          {isMy ? "မင်္ဂလာပါ၊ ကြိုဆိုပါသည်" : "Welcome back, have a great day"}
        </p>

        {/* Quick Today Pulse (Tappable to Dashboard) */}
        <button
          type="button"
          onClick={() => onSelectTab("dashboard")}
          className="mt-3.5 w-full rounded-2xl bg-bg-base border border-border/80 hover:border-brand/40 p-3.5 shadow-2xs flex items-center justify-between gap-3 transition-colors cursor-pointer touch-manipulation active:scale-[0.99]"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            <div className="text-left min-w-0">
              <div className="text-[11px] font-semibold text-text-muted uppercase tracking-wider">
                {isMy ? "ယနေ့အရောင်း" : "Today Sales"}
              </div>
              <div className="text-base font-black font-mono tabular-nums text-text-primary truncate">
                {todaySalesTotal.toLocaleString()} <span className="text-xs font-bold text-text-muted">MMK</span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="px-2.5 py-1 rounded-full bg-bg-subtle border border-border text-xs font-mono font-bold tabular-nums text-text-secondary">
              {todaySalesCount} {isMy ? "စောင်" : "bills"}
            </span>
            <ChevronRightIcon className="w-4 h-4 text-text-muted" />
          </div>
        </button>
      </div>

      {/* 6 Action Tiles Grid */}
      <div className="grid grid-cols-2 gap-3 pt-1">
        {/* 1. Sell */}
        <Card
          onClick={() => onSelectTab("checkout")}
          className="min-h-[104px] p-4 flex flex-col items-center justify-center text-center gap-2.5 cursor-pointer bg-bg-base hover:border-brand/40 active:scale-[0.98] transition-colors border border-border/80 shadow-2xs rounded-2xl touch-manipulation"
        >
          <div className="w-12 h-12 rounded-xl bg-brand/10 text-brand flex items-center justify-center">
            <CartIcon className="w-6 h-6" />
          </div>
          <span className="font-bold text-sm text-text-primary">
            {isMy ? "အရောင်း" : "Sell"}
          </span>
        </Card>

        {/* 2. Stock In */}
        <Card
          onClick={() => onSelectTab("stockIn")}
          className="min-h-[104px] p-4 flex flex-col items-center justify-center text-center gap-2.5 cursor-pointer bg-bg-base hover:border-brand/40 active:scale-[0.98] transition-colors border border-border/80 shadow-2xs rounded-2xl touch-manipulation"
        >
          <div className="w-12 h-12 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex items-center justify-center">
            <PackageIcon className="w-6 h-6" />
          </div>
          <span className="font-bold text-sm text-text-primary">
            {isMy ? "အဝယ်" : "Stock In"}
          </span>
        </Card>

        {/* 3. Inventory */}
        <Card
          onClick={() => onSelectTab("inventory")}
          className="min-h-[104px] p-4 flex flex-col items-center justify-center text-center gap-2.5 cursor-pointer bg-bg-base hover:border-brand/40 active:scale-[0.98] transition-colors border border-border/80 shadow-2xs rounded-2xl touch-manipulation"
        >
          <div className="w-12 h-12 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20 flex items-center justify-center">
            <LayersIcon className="w-6 h-6" />
          </div>
          <span className="font-bold text-sm text-text-primary">
            {isMy ? "လက်ကျန်" : "Inventory"}
          </span>
        </Card>

        {/* 4. Money */}
        <Card
          onClick={() => onSelectTab("moneyFlow")}
          className="min-h-[104px] p-4 flex flex-col items-center justify-center text-center gap-2.5 cursor-pointer bg-bg-base hover:border-brand/40 active:scale-[0.98] transition-colors border border-border/80 shadow-2xs rounded-2xl touch-manipulation"
        >
          <div className="w-12 h-12 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 flex items-center justify-center">
            <DollarIcon className="w-6 h-6" />
          </div>
          <span className="font-bold text-sm text-text-primary">
            {isMy ? "ငွေစာရင်း" : "Money"}
          </span>
        </Card>

        {/* 5. History */}
        <Card
          onClick={() => onSelectTab("history")}
          className="min-h-[104px] p-4 flex flex-col items-center justify-center text-center gap-2.5 cursor-pointer bg-bg-base hover:border-brand/40 active:scale-[0.98] transition-colors border border-border/80 shadow-2xs rounded-2xl touch-manipulation"
        >
          <div className="w-12 h-12 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20 flex items-center justify-center">
            <HistoryIcon className="w-6 h-6" />
          </div>
          <span className="font-bold text-sm text-text-primary">
            {isMy ? "မှတ်တမ်း" : "History"}
          </span>
        </Card>

        {/* 6. Dashboard */}
        <Card
          onClick={() => onSelectTab("dashboard")}
          className="min-h-[104px] p-4 flex flex-col items-center justify-center text-center gap-2.5 cursor-pointer bg-bg-base hover:border-brand/40 active:scale-[0.98] transition-colors border border-border/80 shadow-2xs rounded-2xl touch-manipulation"
        >
          <div className="w-12 h-12 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center">
            <ChartIcon className="w-6 h-6" />
          </div>
          <span className="font-bold text-sm text-text-primary">
            {isMy ? "ဒက်ရှ်ဘုတ်" : "Dashboard"}
          </span>
        </Card>
      </div>

      {/* 7. Manage Other (Payment Methods, Categories, Suppliers) */}
      <Card
        onClick={() => onSelectTab("manageOther")}
        className="p-4 flex items-center justify-between cursor-pointer bg-bg-base hover:border-brand/40 active:scale-[0.99] transition-colors border border-border/80 shadow-2xs rounded-2xl group mt-2 touch-manipulation"
      >
        <div className="flex items-center gap-3 min-w-0 pr-2">
          <div className="w-11 h-11 rounded-xl bg-bg-subtle border border-border text-text-secondary flex items-center justify-center shrink-0">
            <SettingsIcon className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-sm text-text-primary truncate leading-normal py-0.5">
              {isMy ? "အခြား စီမံခန့်ခွဲရန်" : "Manage Other"}
            </div>
            <div className="text-xs text-text-muted truncate leading-normal">
              {isMy ? "ငွေပေးချေမှု၊ အမျိုးအစား၊ ပေးသွင်းသူ၊ ဖျက်ထားသော" : "Payment Methods, Categories, Suppliers, Archived"}
            </div>
          </div>
        </div>
        <ChevronRightIcon className="w-5 h-5 text-text-muted group-hover:text-text-primary transition-colors shrink-0" />
      </Card>

      {/* 8. User Profile & Sign Out Card */}
      <Card className="p-4 bg-bg-base border border-border/80 shadow-2xs rounded-2xl mt-2">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {/* User Avatar Circle */}
            <div className="w-11 h-11 rounded-full bg-brand/10 border-2 border-brand/20 text-brand font-black text-sm flex items-center justify-center shrink-0 shadow-xs">
              {initials}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-bold text-sm text-text-primary truncate leading-normal py-0.5">
                  {displayName}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-brand/10 text-brand border border-brand/20 shrink-0">
                  {roleLabel}
                </span>
              </div>
              <div className="text-xs text-text-muted truncate mt-0.5 font-medium leading-normal">
                {displayEmail}
              </div>
              {branchName && (
                <div className="text-[11px] text-text-muted/80 truncate mt-0.5 font-medium leading-normal">
                  {branchName}
                </div>
              )}
            </div>
          </div>

          {/* Sign Out Button with inline confirmation */}
          {onSignOut && (
            <div className="shrink-0">
              {confirmSignOut ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirmSignOut(false)}
                    className="min-h-[40px] px-3 rounded-xl border border-border bg-bg-subtle text-text-secondary text-xs font-semibold hover:bg-bg-raised active:scale-95 transition-colors cursor-pointer touch-manipulation"
                  >
                    {isMy ? "မလုပ်ပါ" : "Cancel"}
                  </button>
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="min-h-[40px] flex items-center gap-1 px-3 rounded-xl bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 active:scale-95 transition-colors shadow-xs cursor-pointer touch-manipulation"
                  >
                    <LogOutIcon className="w-3.5 h-3.5" />
                    <span>{isMy ? "ထွက်မည်" : "Sign out"}</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmSignOut(true)}
                  className="min-h-[40px] flex items-center gap-1.5 px-3 rounded-xl border border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs font-bold hover:bg-rose-500/15 active:scale-95 transition-colors cursor-pointer touch-manipulation"
                  title={isMy ? "အကောင့်ထွက်မည်" : "Sign out"}
                >
                  <LogOutIcon className="w-3.5 h-3.5" />
                  <span>{isMy ? "ထွက်မည်" : "Sign out"}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </Card>

      {/* Safe bottom spacer ensuring profile card clears the fixed bottom nav bar */}
      <div className="h-8 shrink-0" aria-hidden="true" />
    </div>
  );
}
