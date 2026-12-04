export type NavWorkspace = "retail" | "wholesale" | "grocery";

export type GroceryMobileTab =
  | "home"
  | "checkout"
  | "stockIn"
  | "inventory"
  | "moneyFlow"
  | "history"
  | "dashboard"
  | "manageOther";

export const WORKSPACE_STORAGE_KEY = "branchwise:lastWorkspace";
export const SECTION_STORAGE_PREFIX = "branchwise:lastSection:";
export const MOBILE_TAB_STORAGE_KEY = "branchwise:lastGroceryMobileTab";

export const VALID_WORKSPACES = new Set<NavWorkspace>(["retail", "wholesale", "grocery"]);

export const VALID_MOBILE_TABS = new Set<GroceryMobileTab>([
  "home",
  "checkout",
  "stockIn",
  "inventory",
  "moneyFlow",
  "history",
  "dashboard",
  "manageOther",
]);

const GROCERY_SECTION_ALIASES: Record<string, string> = {
  dashboard: "groceryDashboard",
  grocerydashboard: "groceryDashboard",
  sell: "groceryPos",
  pos: "groceryPos",
  grocerypos: "groceryPos",
  "stock-in": "groceryPurchases",
  stockin: "groceryPurchases",
  purchases: "groceryPurchases",
  grocerypurchases: "groceryPurchases",
  inventory: "groceryInventory",
  groceryinventory: "groceryInventory",
  movements: "groceryMovements",
  grocerymovements: "groceryMovements",
  "money-check": "groceryGeneralCost",
  moneycheck: "groceryGeneralCost",
  "general-cost": "groceryGeneralCost",
  generalcost: "groceryGeneralCost",
  grocerygeneralcost: "groceryGeneralCost",
  "manage-other": "groceryManageOther",
  manageother: "groceryManageOther",
  grocerymanageother: "groceryManageOther",
  sales: "grocerySales",
  grocerysales: "grocerySales",
};

const MOBILE_TAB_ALIASES: Record<string, GroceryMobileTab> = {
  home: "home",
  checkout: "checkout",
  sell: "checkout",
  stockin: "stockIn",
  "stock-in": "stockIn",
  inventory: "inventory",
  moneyflow: "moneyFlow",
  "money-flow": "moneyFlow",
  history: "history",
  dashboard: "dashboard",
  manageother: "manageOther",
  "manage-other": "manageOther",
};

export interface ParsedRoute {
  workspace: NavWorkspace | null;
  section: string | null;
  mobileTab: GroceryMobileTab | null;
  isInvalid: boolean;
  rawPath: string | null;
}

function normalizeGrocerySection(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return GROCERY_SECTION_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

function normalizeMobileTab(raw: string | undefined): GroceryMobileTab | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  return MOBILE_TAB_ALIASES[key] ?? null;
}

/**
 * Parses the current URL hash (or HTTP pathname when no hash is present) into
 * workspace, section, and mobileTab. Returns `isInvalid: true` when an explicit
 * unknown workspace path is supplied so callers can show a fallback instead of
 * silently redirecting to Retail.
 */
export function parseRoute(
  hash: string,
  pathname = "",
  protocol = "https:",
): ParsedRoute {
  let rawPath: string | null = null;

  const trimmedHash = (hash || "").trim();
  if (trimmedHash && trimmedHash !== "#" && trimmedHash !== "#/") {
    rawPath = trimmedHash.replace(/^#\/?/, "");
  } else if (protocol === "http:" || protocol === "https:") {
    const cleanPath = (pathname || "").replace(/^\/+|\/+$/g, "");
    if (cleanPath && cleanPath !== "index.html") {
      rawPath = cleanPath;
    }
  }

  if (!rawPath) {
    return {
      workspace: null,
      section: null,
      mobileTab: null,
      isInvalid: false,
      rawPath: null,
    };
  }

  const parts = rawPath.split("/").filter(Boolean);
  if (parts.length === 0) {
    return {
      workspace: null,
      section: null,
      mobileTab: null,
      isInvalid: false,
      rawPath: null,
    };
  }

  const wsCandidate = parts[0].toLowerCase() as NavWorkspace;
  if (!VALID_WORKSPACES.has(wsCandidate)) {
    return {
      workspace: null,
      section: null,
      mobileTab: null,
      isInvalid: true,
      rawPath,
    };
  }

  if (wsCandidate === "grocery") {
    if (parts[1]?.toLowerCase() === "mobile") {
      const mobileTab = normalizeMobileTab(parts[2]) ?? "home";
      return {
        workspace: "grocery",
        section: null,
        mobileTab,
        isInvalid: false,
        rawPath,
      };
    }
    const section = normalizeGrocerySection(parts[1]);
    return {
      workspace: "grocery",
      section,
      mobileTab: null,
      isInvalid: false,
      rawPath,
    };
  }

  return {
    workspace: wsCandidate,
    section: parts[1] ? parts[1].trim() : null,
    mobileTab: null,
    isInvalid: false,
    rawPath,
  };
}

export function buildRouteHash(
  workspace: NavWorkspace,
  section: string,
  mobileTab?: GroceryMobileTab | null,
): string {
  if (workspace === "grocery" && mobileTab) {
    return `#/grocery/mobile/${mobileTab}`;
  }
  return `#/${workspace}/${section}`;
}

export function readStoredWorkspace(): NavWorkspace {
  try {
    const stored = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (stored === "wholesale" || stored === "grocery" || stored === "retail") {
      return stored;
    }
  } catch {
    // ignore storage errors
  }
  return "retail";
}

export function readStoredSection(workspace: NavWorkspace): string | null {
  try {
    const stored = window.localStorage.getItem(`${SECTION_STORAGE_PREFIX}${workspace}`);
    return stored || null;
  } catch {
    return null;
  }
}

export function writeStoredNavigation(workspace: NavWorkspace, section: string): void {
  try {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, workspace);
    window.localStorage.setItem(`${SECTION_STORAGE_PREFIX}${workspace}`, section);
  } catch {
    // ignore storage errors
  }
}

export function readStoredMobileTab(): GroceryMobileTab {
  try {
    const stored = window.localStorage.getItem(MOBILE_TAB_STORAGE_KEY);
    if (stored && VALID_MOBILE_TABS.has(stored as GroceryMobileTab)) {
      return stored as GroceryMobileTab;
    }
  } catch {
    // ignore storage errors
  }
  return "home";
}

export function writeStoredMobileTab(tab: GroceryMobileTab): void {
  try {
    window.localStorage.setItem(MOBILE_TAB_STORAGE_KEY, tab);
  } catch {
    // ignore storage errors
  }
}
