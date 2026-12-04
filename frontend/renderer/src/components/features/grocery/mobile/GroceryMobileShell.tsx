import React, { useState, useEffect, useMemo, useRef } from "react";
import type { Session } from "@renderer/lib/auth";
import type { Profile } from "@renderer/components/features/types";
import { readLastKnown } from "@renderer/lib/lastKnown";
import {
  buildRouteHash,
  parseRoute,
  readStoredMobileTab,
  writeStoredMobileTab,
} from "@renderer/lib/navigation";
import { getLocalTodayString } from "./dateUtils";
import { extractRecordDate } from "../groceryDomainMath";
import { getGroceryApiBaseUrl } from "../groceryApi";
import { DEFAULT_GROCERY_BRANCH_ID } from "../groceryConstants";
import { GroceryMobileHome, type MobileTab } from "./GroceryMobileHome";
import { GroceryMobileCheckout } from "./GroceryMobileCheckout";
import { GroceryMobileStockIn } from "./GroceryMobileStockIn";
import { GroceryMobileInventory } from "./GroceryMobileInventory";
import { GroceryMobileMoneyFlow } from "./GroceryMobileMoneyFlow";
import { GroceryMobileHistory } from "./GroceryMobileHistory";
import { GroceryMobileDashboard } from "./GroceryMobileDashboard";
import { GroceryMobileManageOther } from "./GroceryMobileManageOther";
import { useToast } from "@renderer/lib/useToast";
import { MobileNavProvider, useMobileNav } from "./useMobileNavigation";
import {
  HomeIcon,
  CartIcon,
  PackageIcon,
  DollarIcon,
  HistoryIcon,
  LayersIcon,
  ChevronLeftIcon,
  RefreshIcon,
} from "./mobileIcons";

interface GroceryMobileShellProps {
  session: Session | null;
  profile?: Profile | null;
  onSignOut?: () => void;
  branchId?: string;
  branchName?: string;
  products: any[];
  suppliers: any[];
  categories: any[];
  paymentMethods: any[];
  inventory: any[];
  salesHistory: any[];
  purchasesHistory: any[];
  movements?: any[];
  lang?: "en" | "my";
  onRefreshData?: () => void;
}

export function GroceryMobileShell(props: GroceryMobileShellProps): React.JSX.Element {
  return (
    <MobileNavProvider>
      <GroceryMobileShellInner {...props} />
    </MobileNavProvider>
  );
}

function GroceryMobileShellInner({
  session,
  profile: profileProp,
  onSignOut,
  branchId = DEFAULT_GROCERY_BRANCH_ID,
  branchName,
  products,
  suppliers,
  categories,
  paymentMethods,
  inventory,
  salesHistory,
  purchasesHistory,
  movements = [],
  lang: propLang,
  onRefreshData,
}: GroceryMobileShellProps): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<MobileTab>(() => {
    const parsed = parseRoute(
      window.location.hash,
      window.location.pathname,
      window.location.protocol,
    );
    return (parsed.mobileTab as MobileTab | null) ?? readStoredMobileTab();
  });
  const isPopStateRef = useRef(false);
  const hasSyncedInitialTabRef = useRef(false);
  const parentTabStackRef = useRef<MobileTab[]>([]);
  const mobileNav = useMobileNav();

  useEffect(() => {
    writeStoredMobileTab(activeTab);
    const targetHash = buildRouteHash("grocery", "groceryDashboard", activeTab);
    if (window.location.hash !== targetHash) {
      if (isPopStateRef.current || !hasSyncedInitialTabRef.current) {
        window.history.replaceState(null, "", targetHash);
      } else {
        window.location.hash = targetHash;
      }
    }
    isPopStateRef.current = false;
    hasSyncedInitialTabRef.current = true;
  }, [activeTab]);

  useEffect(() => {
    function handleMobileRouteChange(): void {
      if (mobileNav?.handlePopState()) {
        return;
      }
      const parsed = parseRoute(
        window.location.hash,
        window.location.pathname,
        window.location.protocol,
      );
      if (parsed.mobileTab) {
        isPopStateRef.current = true;
        setActiveTab(parsed.mobileTab as MobileTab);
      }
    }
    window.addEventListener("hashchange", handleMobileRouteChange);
    window.addEventListener("popstate", handleMobileRouteChange);
    return () => {
      window.removeEventListener("hashchange", handleMobileRouteChange);
      window.removeEventListener("popstate", handleMobileRouteChange);
    };
  }, [mobileNav]);
  const [lang, setLang] = useState<"en" | "my">(() => {
    if (propLang) return propLang;
    try {
      const saved = localStorage.getItem("grocery_desktop_lang");
      return saved === "my" ? "my" : "en";
    } catch {
      return "en";
    }
  });
  useEffect(() => {
    if (propLang) {
      setLang(propLang);
    }
  }, [propLang]);
  useEffect(() => {
    try {
      localStorage.setItem("grocery_desktop_lang", lang);
    } catch {}
  }, [lang]);
  const [historySubTab, setHistorySubTab] = useState<"sales" | "stockIn" | "changes" | "closings">("sales");
  const [closingTargetDate, setClosingTargetDate] = useState<string | null>(null);
  const [editingSaleOrder, setEditingSaleOrder] = useState<any | null>(null);
  const [editingPurchaseOrder, setEditingPurchaseOrder] = useState<any | null>(null);
  const [hideShellChrome, setHideShellChrome] = useState(false);
  const [dbBranchName, setDbBranchName] = useState<string | null>(null);

  useEffect(() => {
    setHideShellChrome(false);
  }, [activeTab]);

  const showToast = useToast();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, []);

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      if (onRefreshData) {
        await Promise.resolve(onRefreshData());
      }
      showToast("success", lang === "my" ? "ဒေတာ အသစ်ရယူပြီးပါပြီ ✓" : "Data refreshed ✓");
    } catch {
      showToast("error", lang === "my" ? "ဒေတာ ရယူ၍ မရပါ" : "Failed to refresh data");
    } finally {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => setIsRefreshing(false), 500);
    }
  };

  useEffect(() => {
    const onGlobalRefresh = () => {
      void onRefreshData?.();
    };
    window.addEventListener("grocery:refresh", onGlobalRefresh);
    return () => window.removeEventListener("grocery:refresh", onGlobalRefresh);
  }, [onRefreshData]);

  const apiBaseUrl = getGroceryApiBaseUrl();

  // Dynamically resolve branch name from database only if caller did not provide one
  useEffect(() => {
    setDbBranchName(null);
    if (!branchId || branchName) return;
    let cancelled = false;
    const headers: Record<string, string> = {};
    if (session?.access_token) {
      headers["Authorization"] = `Bearer ${session.access_token}`;
    }
    fetch(`${apiBaseUrl}/api/branches?kind=all`, { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((list: any[]) => {
        if (!cancelled && Array.isArray(list)) {
          const found = list.find((b) => b.id === branchId);
          if (found?.name) {
            setDbBranchName(found.name);
          }
        }
      })
      .catch((err) => console.error("Failed to load branch name from database", err));
    return () => {
      cancelled = true;
    };
  }, [branchId, branchName, session?.access_token, apiBaseUrl]);

  const profile = profileProp || readLastKnown<any>("profile");
  const resolvedBranchName =
    branchName ||
    dbBranchName ||
    (branchId === "a1b2c3d4-e5f6-7890-abcd-demogrocery1" ? "Demo Grocery" : null) ||
    profile?.branch_name ||
    (session?.user as any)?.branch_name ||
    (session?.user as any)?.user_metadata?.branch_name ||
    "Demo Grocery";

  // Always reflect current local device date (safe across midnight)
  const localToday = getLocalTodayString();

  const { todaySalesCount, todaySalesTotal } = useMemo(() => {
    const todaySales = (salesHistory || []).filter((s: any) => {
      return extractRecordDate(s.sale_date, s.created_at) === localToday;
    });

    const billKeys = new Set<string>();
    let total = 0;
    todaySales.forEach((s: any) => {
      const k = s.sale_order_no || `single-${s.id}`;
      billKeys.add(k);
      total += Number(s.total_amount ?? s.line_total ?? s.paid_amount ?? 0);
    });

    return {
      todaySalesCount: billKeys.size,
      todaySalesTotal: total,
    };
  }, [salesHistory, localToday]);

  const isMy = lang === "my";

  const drillToTab = (nextTab: MobileTab) => {
    if (nextTab !== activeTab) {
      parentTabStackRef.current.push(activeTab);
      setActiveTab(nextTab);
    }
  };

  const handleNavigateToRecord = (subTab: "sales" | "stockIn" | "changes" | "closings") => {
    setHistorySubTab(subTab);
    drillToTab("history");
  };

  const handleNavigateToClosing = (date: string) => {
    setClosingTargetDate(date);
    drillToTab("moneyFlow");
  };

  const handleEditSale = (saleGroup: any) => {
    setEditingSaleOrder(saleGroup);
    isPopStateRef.current = true;
    drillToTab("checkout");
  };

  const handleEditPurchase = (purchaseGroup: any) => {
    setEditingPurchaseOrder(purchaseGroup);
    // Replace the detail sheet's history entry with the edit screen.
    isPopStateRef.current = true;
    drillToTab("stockIn");
  };

  const userScope = session?.user?.id || session?.user?.email || "anon";

  const navigateViaBottomNav = (nextTab: MobileTab) => {
    parentTabStackRef.current = [];
    if (nextTab !== "checkout" && editingSaleOrder) {
      setEditingSaleOrder(null);
    }
    if (nextTab !== "stockIn" && editingPurchaseOrder) {
      setEditingPurchaseOrder(null);
    }
    setActiveTab(nextTab);
  };

  const handleShellBack = () => {
    if (mobileNav?.triggerBack()) {
      return;
    }
    if (activeTab === "checkout" && editingSaleOrder) {
      try {
        localStorage.removeItem(`grocery_mobile_cart_draft_${userScope}_${branchId || "default"}`);
      } catch {}
      setEditingSaleOrder(null);
      setHistorySubTab("sales");
      const prev = parentTabStackRef.current.pop();
      setActiveTab(prev ?? "history");
      return;
    }
    if (activeTab === "stockIn" && editingPurchaseOrder) {
      try {
        localStorage.removeItem(`grocery_mobile_stock_in_draft_${branchId || "default"}_${userScope}`);
      } catch {}
      setEditingPurchaseOrder(null);
      setHistorySubTab("stockIn");
      const prev = parentTabStackRef.current.pop();
      setActiveTab(prev ?? "history");
      return;
    }
    const prev = parentTabStackRef.current.pop();
    setActiveTab(prev ?? "home");
  };

  const getTabTitle = (tab: MobileTab) => {
    switch (tab) {
      case "home":
        return { en: "Home", my: "ပင်မ" };
      case "checkout":
        return editingSaleOrder
          ? { en: "Edit Sale", my: "အရောင်းပြင်ဆင်ရန်" }
          : { en: "Sell", my: "အရောင်း" };
      case "stockIn":
        return editingPurchaseOrder
          ? { en: "Edit Stock In", my: "အဝယ်ပြင်ဆင်ရန်" }
          : { en: "Stock In", my: "အဝယ်" };
      case "inventory":
        return { en: "Inventory", my: "လက်ကျန်" };
      case "moneyFlow":
        return { en: "Money", my: "ငွေစာရင်း" };
      case "history":
        return { en: "History", my: "မှတ်တမ်း" };
      case "dashboard":
        return { en: "Dashboard", my: "ဒက်ရှ်ဘုတ်" };
      case "manageOther":
        return { en: "Manage Other", my: "အခြား စီမံခန့်ခွဲရန်" };
      default:
        return { en: "Home", my: "ပင်မ" };
    }
  };

  const title = getTabTitle(activeTab);

  const BOTTOM_NAV_TABS = new Set<MobileTab>([
    "home",
    "checkout",
    "stockIn",
    "inventory",
    "moneyFlow",
    "history",
  ]);

  const showShellBackButton =
    !BOTTOM_NAV_TABS.has(activeTab) ||
    parentTabStackRef.current.length > 0 ||
    (activeTab === "checkout" && Boolean(editingSaleOrder)) ||
    (activeTab === "stockIn" && Boolean(editingPurchaseOrder));

  const bottomNavItems: Array<{
    tab: MobileTab;
    labelEn: string;
    labelMy: string;
    Icon: React.ComponentType<{ className?: string }>;
    isActive: boolean;
  }> = [
    {
      tab: "home",
      labelEn: "Home",
      labelMy: "ပင်မ",
      Icon: HomeIcon,
      isActive: activeTab === "home" || activeTab === "dashboard",
    },
    {
      tab: "checkout",
      labelEn: "Sell",
      labelMy: "အရောင်း",
      Icon: CartIcon,
      isActive: activeTab === "checkout",
    },
    {
      tab: "stockIn",
      labelEn: "Stock In",
      labelMy: "အဝယ်",
      Icon: PackageIcon,
      isActive: activeTab === "stockIn",
    },
    {
      tab: "inventory",
      labelEn: "Inventory",
      labelMy: "လက်ကျန်",
      Icon: LayersIcon,
      isActive: activeTab === "inventory",
    },
    {
      tab: "moneyFlow",
      labelEn: "Money",
      labelMy: "ငွေစာရင်း",
      Icon: DollarIcon,
      isActive: activeTab === "moneyFlow",
    },
    {
      tab: "history",
      labelEn: "History",
      labelMy: "မှတ်တမ်း",
      Icon: HistoryIcon,
      isActive: activeTab === "history",
    },
  ];

  return (
    <div className={`w-full h-full min-h-0 bg-bg-subtle flex flex-col justify-between text-text-primary antialiased ${isMy ? "leading-relaxed" : ""}`}>
      {/* 1. Mobile Topbar (hidden when secondary stack page takes over full screen) */}
      {!hideShellChrome && (
        <header className="sticky top-0 z-40 bg-bg-base/95 backdrop-blur-md border-b border-border shadow-xs px-3.5 min-h-[52px] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            {showShellBackButton && (
              <button
                type="button"
                onClick={handleShellBack}
                className="min-w-[44px] min-h-[44px] -ml-2 rounded-xl text-text-primary hover:text-brand hover:bg-bg-subtle active:scale-95 transition-transform flex items-center justify-center shrink-0 touch-manipulation cursor-pointer"
                aria-label="Back"
              >
                <ChevronLeftIcon className="w-5 h-5 stroke-[2.2]" />
              </button>
            )}
            <div className="min-w-0">
              <h1 className="font-extrabold text-base tracking-tight text-text-primary truncate leading-normal py-0.5">
                {title.en}{" "}
                <span className="text-xs font-medium text-text-muted">/ {title.my}</span>
              </h1>
            </div>
          </div>

          {/* Topbar Right Controls: Refresh Button & Language Toggle */}
          <div className="flex items-center gap-1.5 shrink-0">
            {onRefreshData && (
              <button
                type="button"
                onClick={handleRefresh}
                disabled={isRefreshing}
                title={lang === "my" ? "ဒေတာ အသစ်ရယူမည်" : "Refresh Data"}
                className={`min-w-[38px] min-h-[38px] rounded-xl border border-border bg-bg-subtle text-text-secondary hover:text-brand hover:bg-brand/10 active:scale-90 transition-all flex items-center justify-center touch-manipulation cursor-pointer ${
                  isRefreshing ? "opacity-75" : ""
                }`}
                aria-label="Refresh data"
              >
                <RefreshIcon className={`w-4 h-4 ${isRefreshing ? "animate-spin text-brand" : ""}`} />
              </button>
            )}

            <div className="flex rounded-xl border border-border overflow-hidden text-xs bg-bg-subtle">
              <button
                type="button"
                onClick={() => setLang("en")}
                className={`min-h-[36px] px-2.5 font-bold transition-colors touch-manipulation cursor-pointer ${
                  lang === "en" ? "bg-brand text-white" : "text-text-muted hover:text-text-primary"
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLang("my")}
                className={`min-h-[36px] px-2.5 font-bold transition-colors touch-manipulation cursor-pointer ${
                  lang === "my" ? "bg-brand text-white" : "text-text-muted hover:text-text-primary"
                }`}
              >
                မြ
              </button>
            </div>
          </div>
        </header>
      )}

      {/* 2. Mobile Main View Area */}
      <main className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
        {activeTab === "home" && (
          <GroceryMobileHome
            onSelectTab={drillToTab}
            lang={lang}
            branchName={resolvedBranchName}
            todaySalesCount={todaySalesCount}
            todaySalesTotal={todaySalesTotal}
            profile={profile}
            email={session?.user?.email}
            onSignOut={onSignOut}
          />
        )}

        {activeTab === "checkout" && (
          <GroceryMobileCheckout
            session={session}
            branchId={branchId}
            branchName={resolvedBranchName}
            products={products}
            inventory={inventory}
            paymentMethods={paymentMethods}
            lang={lang}
            editingOrder={editingSaleOrder}
            onClearEditing={() => {
              setEditingSaleOrder(null);
            }}
            onCancelEdit={() => {
              setEditingSaleOrder(null);
              setHistorySubTab("sales");
              setActiveTab("history");
            }}
            onSaleCompleted={onRefreshData}
            onNavigateToRecord={handleNavigateToRecord}
            onFullScreenChange={setHideShellChrome}
          />
        )}

        {activeTab === "stockIn" && (
          <GroceryMobileStockIn
            session={session}
            branchId={branchId}
            products={products}
            inventory={inventory}
            categories={categories}
            suppliers={suppliers}
            purchasesHistory={purchasesHistory}
            lang={lang}
            editingOrder={editingPurchaseOrder}
            onClearEditing={() => {
              setEditingPurchaseOrder(null);
            }}
            onCancelEdit={() => {
              setEditingPurchaseOrder(null);
              setHistorySubTab("stockIn");
              setActiveTab("history");
            }}
            onStockInCompleted={onRefreshData}
            onRefreshData={onRefreshData}
            onNavigateToRecord={handleNavigateToRecord}
            onFullScreenChange={setHideShellChrome}
          />
        )}

        {activeTab === "inventory" && (
          <GroceryMobileInventory
            session={session}
            userRole={profile?.role}
            branchId={branchId}
            products={products}
            inventory={inventory}
            categories={categories}
            purchasesHistory={purchasesHistory}
            lang={lang}
            onInventoryUpdated={onRefreshData}
            onNavigateToRecord={handleNavigateToRecord}
            onNavigateToStockIn={() => drillToTab("stockIn")}
            onFullScreenChange={setHideShellChrome}
          />
        )}

        {activeTab === "moneyFlow" && (
          <GroceryMobileMoneyFlow
            session={session}
            branchId={branchId}
            lang={lang}
            sales={salesHistory}
            paymentMethods={paymentMethods}
            initialDate={closingTargetDate || undefined}
            onRefreshData={onRefreshData}
            onNavigateToRecord={handleNavigateToRecord}
          />
        )}

        {activeTab === "history" && (
          <GroceryMobileHistory
            session={session}
            branchId={branchId}
            branchName={resolvedBranchName}
            sales={salesHistory}
            purchases={purchasesHistory}
            movements={movements}
            initialSubTab={historySubTab}
            lang={lang}
            onNavigateToClosing={handleNavigateToClosing}
            onEditSale={handleEditSale}
            onEditPurchase={handleEditPurchase}
            onDataChanged={onRefreshData}
          />
        )}

        {activeTab === "dashboard" && (
          <GroceryMobileDashboard
            sales={salesHistory}
            purchases={purchasesHistory}
            inventory={inventory}
            session={session}
            branchId={branchId}
            branchName={resolvedBranchName}
            lang={lang}
            onNavigate={(tab, targetDate) => {
              if (tab === "moneyFlow" && targetDate) {
                setClosingTargetDate(targetDate);
              }
              drillToTab(tab);
            }}
          />
        )}

        {activeTab === "manageOther" && (
          <GroceryMobileManageOther
            session={session}
            branchId={branchId}
            categories={categories}
            suppliers={suppliers}
            paymentMethods={paymentMethods}
            products={products}
            lang={lang}
            onRefreshData={onRefreshData}
            onBack={handleShellBack}
          />
        )}
      </main>

      {/* 3. Mobile Bottom Navigation Bar (Fixed with iOS Safe Area, hidden during full-screen stack flows) */}
      {!hideShellChrome && (
        <nav
          className="fixed bottom-0 left-0 right-0 z-40 bg-bg-base border-t border-border shadow-md max-w-lg mx-auto"
          style={{ paddingBottom: "max(6px, env(safe-area-inset-bottom))" }}
        >
          <div className="grid grid-cols-6 min-h-[62px] py-1 px-1">
            {bottomNavItems.map(({ tab, labelEn, labelMy, Icon, isActive }) => (
              <button
                key={tab}
                type="button"
                aria-current={isActive ? "page" : undefined}
                onClick={() => navigateViaBottomNav(tab)}
                className="min-h-[48px] flex flex-col items-center justify-center gap-0.5 min-w-0 px-0.5 transition-colors touch-manipulation cursor-pointer"
              >
                <span
                  className={`w-10 h-7 rounded-full flex items-center justify-center transition-colors duration-150 ${
                    isActive ? "bg-brand/12 text-brand" : "text-text-muted"
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" />
                </span>
                <span
                  className={`text-[10px] leading-normal py-0.5 truncate max-w-full ${
                    isActive ? "font-bold text-brand" : "font-medium text-text-muted"
                  }`}
                >
                  {isMy ? labelMy : labelEn}
                </span>
              </button>
            ))}
          </div>
        </nav>
      )}
    </div>
  );
}
