/**
 * In-Browser Interactive Demo Mock Layer
 * 
 * Intercepts network calls when running in standalone demo mode (e.g. Vercel deployment
 * without an external backend), providing instant, rich, realistic retail & wholesale
 * datasets so the entire platform is 100% interactive and functional out-of-the-box.
 */

import type { Session } from "./auth";

interface MockUser {
  id: string;
  email: string;
  name: string;
  role: "admin" | "wholesale" | "retail" | "retail_management" | "development" | "grocery";
  branch_id: string | null;
  branch_name: string | null;
}

const DEMO_USERS: Record<string, MockUser> = {
  "admin@branchwise.app": {
    id: "usr-admin",
    email: "admin@branchwise.app",
    name: "Admin User",
    role: "admin",
    branch_id: null,
    branch_name: null,
  },
  "wholesale@branchwise.app": {
    id: "usr-wholesale",
    email: "wholesale@branchwise.app",
    name: "Wholesale Manager",
    role: "wholesale",
    branch_id: "b-wh",
    branch_name: "Central Distribution Warehouse",
  },
  "grocery@branchwise.app": {
    id: "usr-grocery",
    email: "grocery@branchwise.app",
    name: "Grocery Manager",
    role: "grocery",
    branch_id: "b-grocery",
    branch_name: "Demo Grocery",
  },
  "downtown@branchwise.dev": {
    id: "usr-downtown",
    email: "downtown@branchwise.dev",
    name: "Downtown Flagship Staff",
    role: "retail",
    branch_id: "b-1",
    branch_name: "Downtown Flagship",
  },
  "central@branchwise.dev": {
    id: "usr-central",
    email: "central@branchwise.dev",
    name: "CentralStore Staff",
    role: "retail",
    branch_id: "b-2",
    branch_name: "CentralStore",
  },
};

const DEFAULT_USER: MockUser = DEMO_USERS["admin@branchwise.app"];
let currentUser: MockUser = DEFAULT_USER;

const DEMO_BRANCHES = [
  { id: "b-1", name: "Downtown Flagship", phone_number: "555-0101", address: "100 Commercial Avenue, Metro City" },
  { id: "b-2", name: "CentralStore", phone_number: "555-0102", address: "200 Central Parkway, Metro City" },
  { id: "b-3", name: "BranchAlpha", phone_number: "555-0103", address: "300 Alpha Boulevard, North District" },
  { id: "b-4", name: "WestMall", phone_number: "555-0104", address: "400 West Avenue, West End" },
];

const DEMO_SETTINGS = {
  stock_forward_fallback_window_days: 7,
  purchase_lookback_window_days: 30,
  stock_lookback_window_days: 30,
  theme: "light",
  sale_warning_window_days: 7,
  purchase_warning_window_days: 7,
  sale_list_window_days: 90,
  purchase_list_window_days: 90,
  show_buying_price_source: true,
  daily_check_cutoff_time: "21:00",
  branch_health_weights: {
    sales: 0.3,
    profit: 0.25,
    inventory: 0.2,
    customer: 0.15,
    data_quality: 0.1,
  },
  purchasing_buffer_months: { a: 1.5, b: 2.0, c: 3.0 },
  today_exchange_rates: { USD: "2100", THB: "65.5", CNY: "292" },
  wholesale_profit: { kind: "percent", value: 15 },
};

function restoreMockUser(): MockUser | null {
  try {
    const raw = window.localStorage.getItem("branchwise:session");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    return parsed.access_token?.startsWith("mock-jwt-token-")
      ? DEMO_USERS[parsed.user?.email] ?? null
      : null;
  } catch {
    return null;
  }
}

let isMockSession = false;

export function startDemoSession(email: string): Session {
  const user = DEMO_USERS[email];
  if (!user) throw new Error("Unknown demo account");
  currentUser = user;
  isMockSession = true;
  const session: Session = {
    access_token: `mock-jwt-token-${user.role}`,
    session: "mock-session-token",
    user: { id: user.id, email: user.email, name: user.name },
  };
  try { window.localStorage.setItem("branchwise:session", JSON.stringify(session)); } catch { /* Session works until reload. */ }
  return session;
}

export function setupDemoMock(): void {
  const originalFetch = window.fetch;
  const restoredUser = restoreMockUser();
  if (restoredUser) {
    currentUser = restoredUser;
    isMockSession = true;
  }

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

    // Only intercept API calls
    if (!urlStr.includes("/api/")) {
      return originalFetch(input, init);
    }

    if (!isMockSession) return originalFetch(input, init);

    // Mock response helper
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      });

    const _method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    const url = new URL(urlStr, window.location.origin);
    const path = url.pathname;

    // 1. Auth & Me
    if (path.includes("/api/auth/logout") || path.endsWith("/auth/logout")) {
      isMockSession = false;
      currentUser = DEFAULT_USER;
      return json({ status: "ok" });
    }

    if (path.includes("/api/auth/refresh") || path.endsWith("/auth/refresh")) {
      return json({ access_token: "mock-jwt-token-" + currentUser.role, session: "mock-session-token" });
    }

    if (path.includes("/api/me") || path.endsWith("/me")) {
      return json(currentUser);
    }

    if (_method !== "GET" && !path.startsWith("/api/chat")) {
      return json({ detail: "Demo mode is read-only." }, 403);
    }

    // 2. Health & Heartbeats
    if (path.includes("/api/health")) {
      return json({ status: "ok", database: "ok" });
    }

    // 3. Branches & Settings
    if (path.includes("/api/branches")) {
      return json(url.searchParams.get("kind") === "all"
        ? [...DEMO_BRANCHES, { id: "b-wh", name: "Central Distribution Warehouse" }]
        : DEMO_BRANCHES);
    }

    if (path.includes("/api/settings/theme")) {
      return json({ theme: "light" });
    }

    if (path.includes("/api/settings")) {
      return json(DEMO_SETTINGS);
    }

    if (
      path.includes("/api/imports/data-version") ||
      path.includes("/api/wholesale/data-version") ||
      path.includes("/api/wholesale/monitoring/data-version")
    ) {
      return json({ version: 1 });
    }

    if (path.includes("/api/grocery/overview")) {
      return json({
        total_products: 0,
        total_stock_value: 0,
        total_boxes: 0,
        total_pieces: 0,
        total_debt: 0,
        gross_profit_today: 0,
        total_expenses_today: 0,
        total_profit_today: 0,
      });
    }

    if (path.includes("/api/wholesale/monitoring/summary")) {
      return json({
        physical_stock_sets: 420,
        available_sets: 310,
        committed_sets: 110,
        incoming_stock_sets: 185,
        supplier_sets: 90,
        transit_sets: 95,
        backlog_sets: 24,
        money_received: 88400000,
        unpaid_by_customers: 15400000,
        to_pay_suppliers: 12200000,
        inventory_value: 64500000,
        pipeline: [],
        locations: [
          { name: "Downtown Gate", sets: 240, color: "#0D9488" },
          { name: "Market Street Gate", sets: 180, color: "#5252E8" },
        ],
        fulfillment: { total_orders: 42, delivered: 34, pending_shipment: 8 },
        revenue_this_period: 103800000,
        factories: [],
      });
    }

    if (path.includes("/api/grocery/meta")) {
      return json({
        products: [],
        suppliers: [],
        categories: [],
        payment_methods: [
          { id: "pm-cash", name: "Cash" },
          { id: "pm-kpay", name: "Mobile Pay" },
        ],
      });
    }

    if (path.includes("/api/grocery/next-stock-code")) {
      return json({ stock_code: "BW-0001" });
    }

    if (path.includes("/api/wholesale/places/recent")) {
      return json({
        gates: ["Downtown Gate", "Market Street Gate"],
        warehouses: ["Main Warehouse"],
      });
    }

    if (path.includes("/api/dashboard/decisions")) {
      const branchId = url.searchParams.get("branch_id") || "b-1";
      const branch = DEMO_BRANCHES.find((b) => b.id === branchId) || DEMO_BRANCHES[0];
      return json({
        branch_id: branch.id,
        branch_name: branch.name,
        alerts: [],
      });
    }

    // 4. Retail Dashboard Overview & Summary
    if (path.includes("/api/dashboard/overview")) {
      const branchId = url.searchParams.get("branch_id") || "b-1";
      const branch = DEMO_BRANCHES.find((b) => b.id === branchId) || DEMO_BRANCHES[0];
      return json({
        branch_id: branch.id,
        branch_name: branch.name,
        date_from: "2026-10-01",
        date_to: "2026-10-31",
        previous_date_from: "2026-09-01",
        previous_date_to: "2026-09-30",
        overall_score: 88.5,
        status: "healthy",
        scored_weight: 1.0,
        dimensions: [
          {
            key: "sales",
            label: "Sales Velocity",
            description: "Revenue trajectory and growth vs prior window",
            weight: 0.3,
            effective_weight: 0.3,
            score: 92.0,
            status: "healthy",
            insufficient_data_reason: null,
            sub_metrics: [],
          },
          {
            key: "profit",
            label: "Gross Profit Margin",
            description: "Product markup and net margin retention",
            weight: 0.25,
            effective_weight: 0.25,
            score: 87.0,
            status: "healthy",
            insufficient_data_reason: null,
            sub_metrics: [],
          },
          {
            key: "inventory",
            label: "Stock Health",
            description: "Reconciliation discrepancy and turnover velocity",
            weight: 0.2,
            effective_weight: 0.2,
            score: 85.0,
            status: "healthy",
            insufficient_data_reason: null,
            sub_metrics: [],
          },
          {
            key: "customer",
            label: "Customer Volume",
            description: "Transaction density and basket size",
            weight: 0.15,
            effective_weight: 0.15,
            score: 89.0,
            status: "healthy",
            insufficient_data_reason: null,
            sub_metrics: [],
          },
          {
            key: "data_quality",
            label: "Import Freshness",
            description: "On-time daily POS uploads and audit alignment",
            weight: 0.1,
            effective_weight: 0.1,
            score: 95.0,
            status: "healthy",
            insufficient_data_reason: null,
            sub_metrics: [],
          },
        ],
        weights: {
          dimensions: DEMO_SETTINGS.branch_health_weights,
          sub_metrics: {},
          defaults: { dimensions: DEMO_SETTINGS.branch_health_weights, sub_metrics: {} },
          customised: false,
        },
        alerts: [
          {
            id: "alt-1",
            severity: "normal",
            dimension: "sales",
            title: "Weekend Sales Spike (+18.4%)",
            summary: "Downtown Flagship achieved higher than expected basket volume on Saturday.",
            what_happened: "Promotion campaign drove higher foot traffic across Footwear categories.",
            recommended_action: "Maintain current weekend staffing levels.",
            link: "revenue",
            measure: "sales_growth",
            context: "Current vs previous 7-day period",
            facts: [
              { label: "Net Revenue", value: "48,500,000 Ks", change: "+18.4%", tone: "good", direction: "up" },
              { label: "Transactions", value: "1,240 slips", change: "+14.2%", tone: "good", direction: "up" },
            ],
            table: null,
            evidence_days: 7,
          },
        ],
      });
    }

    if (path === "/api/users") {
      if (_method !== "GET") return json({ detail: "Demo accounts are read-only." }, 403);
      return json(Object.values(DEMO_USERS).filter((user) => user.role !== "grocery"));
    }
    if (path.startsWith("/api/users/")) {
      return json({ detail: "Demo accounts are read-only." }, 403);
    }

    const branchId = url.searchParams.get("branch_id") || "b-1";
    const branch = DEMO_BRANCHES.find((item) => item.id === branchId) || DEMO_BRANCHES[0];
    const dateFrom = url.searchParams.get("date_from") || "2026-10-01";
    const dateTo = url.searchParams.get("date_to") || "2026-10-31";
    const common = { branch_id: branch.id, branch_name: branch.name, period: "demo", date_from: dateFrom, date_to: dateTo, as_of: dateTo };
    const kpis = { net_revenue: 48500000, gross_profit: 14200000, profit_margin_pct: 29.3, transaction_count: 1240, avg_sale: 39112, quantity_sold: 1830, selling_sku_count: 148, dead_stock_count: 18, active_stock_count: 282, total_products_count: 300, dead_stock_pct: 6 };
    const products = [
      { stock_code: "BW-1001", description: "Classic sneaker", qty: 240, net_revenue: 7200000, avg_selling_price: 30000 },
      { stock_code: "BW-1002", description: "Everyday sandal", qty: 180, net_revenue: 4500000, avg_selling_price: 25000 },
    ];
    const kpi = (value: number) => ({ value, previous_value: value / 1.1, delta_pct: 10 });
    if (path === "/api/dashboard/all-summary") {
      return json({ ...common, branch_name: "All branches", kpis,
        branches: DEMO_BRANCHES.map((item, i) => ({ branch_id: item.id, branch_name: item.name, sales: [21500000, 14200000, 8300000, 4500000][i], growth_pct: 10, profit: [6450000, 4118000, 2407000, 1225000][i], margin_pct: 29, pairs_sold: [650, 510, 390, 280][i], avg_transaction: 39112, inventory_value: 12000000 })),
        monthly_trend: DEMO_BRANCHES.map((item, i) => ({ branch_id: item.id, branch_name: item.name, monthly: Array.from({ length: 12 }, (_, month) => (i + 1) * (month + 5) * 100000) })),
      });
    }
    if (path === "/api/dashboard/summary") {
      return json({ ...common, kpis, category_revenue: [{ category: "Footwear", net_revenue: 30000000, share_pct: 61.9 }, { category: "Accessories", net_revenue: 18500000, share_pct: 38.1 }],
        inventory_condition: { dead_stock_count: 18, active_stock_count: 282, total_products_count: 300, dead_stock_pct: 6, risk_alert: "18 products need attention." },
        customer_demand: { summary: "Afternoons are the busiest period.", peak_period: "14:00–15:00", peak_hour_desc: "Peak activity is in the afternoon.", busiest_hour: null, hourly: [{ hour: "14:00", count: 120, net_revenue: 4500000 }], footfall_heatmap: [] }, top_products: products });
    }
    if (path === "/api/dashboard/all-revenue" || path === "/api/dashboard/revenue") {
      const revenue = kpi(48500000), quantity = kpi(1830), transactions = kpi(1240);
      const year = new Date().getFullYear();
      return json({ ...common, net_revenue: revenue, transaction_count: transactions, avg_basket: kpi(39112), quantity_sold: quantity,
        trend: [{ date: dateFrom, net_revenue: 48500000 }], top_products: products, heatmap: [],
        sales_performance: { current_year: year, previous_year: year - 1, kpis: { revenue, quantity, transactions, revenue_per_pair: kpi(26502) }, monthly: [] } });
    }
    if (path === "/api/dashboard/cost" || path === "/api/dashboard/all-cost") {
      return json({ ...common, estimated_cogs: kpi(34300000), estimated_gross_margin_pct: kpi(29.3), estimated_margin_per_basket: kpi(11452),
        profit_breakdown: { revenue: 48500000, cost_of_goods: 34300000, gross_profit: 14200000, gross_margin_pct: 29.3, salary: { value: 2000000, complete: true, missing: [] }, daily_usage: { value: 500000, complete: true, days_missing: 0, days_expected: 1 }, operating_cost: 2500000, complete: true, reasons: [], net_profit: { value: 11700000, margin_pct: 24.1, per_transaction: 9435, previous_value: 10500000, delta_pct: 11.4 } }, trend: [], products: [] });
    }
    if (path === "/api/dashboard/customer" || path === "/api/dashboard/all-customer") {
      return json({ ...common, total_transactions: kpi(1240), conversion_rate: { value: null, previous_value: null, delta_pct: null }, busiest_hour: null, footfall_heatmap: [], transaction_count_trend: [{ date: dateFrom, transaction_count: 1240 }], items_per_basket_histogram: [{ items: 1, count: 650 }, { items: 2, count: 420 }, { items: 3, count: 170 }] });
    }
    if (path === "/api/dashboard/inventory" || path === "/api/dashboard/all-inventory") {
      return json({ ...common, sku_count: 300, critical_count: 3, low_count: 8, watch_count: 12, estimated_stock_value: 65000000, potential_sale_value: 92000000, dead_stock_count: 18, stock_qty_by_category: [{ category: "Footwear", qty: 920 }, { category: "Accessories", qty: 310 }], low_stock_items: [], dead_stock_items: [] });
    }

    // 5. Retail Sales, Inventory & Purchases
    if (path === "/api/inventory" || path === "/api/purchases") {
      const rows = path === "/api/inventory"
        ? [
            { Branch: "Downtown Flagship", Snapshot_At: "2026-10-31T17:00:00", StockCode: "SH-901-BLK", Description: "Classic Leather Loafer (Black / 42)", Group: "Footwear", On_Hand_Qty: 42, Buying_Price: 31000, Selling_Price: 45000, Location: "Downtown Flagship" },
            { Branch: "CentralStore", Snapshot_At: "2026-10-31T17:00:00", StockCode: "SN-108-WHT", Description: "Lightweight Runner (White / 39)", Group: "Footwear", On_Hand_Qty: 28, Buying_Price: 26500, Selling_Price: 38000, Location: "CentralStore" },
          ]
        : [{ Branch: "Downtown Flagship", PurchaseNumber: "PO-2609-012", Date: "2026-10-20", StockCode: "SH-901-BLK", Description: "Classic Leather Loafer (Black / 42)", Quantity: 60, UOM: "pair", Buying_Price: 31000, Location: "Downtown Flagship" }];
      const filtered = rows.filter((row) => !url.searchParams.get("branch") || row.Branch === url.searchParams.get("branch"));
      return json({ rows: filtered, total: filtered.length, facets: {} });
    }
    if (path === "/api/sales" || path === "/api/data-overview") {
      const rows = [
          {
            Branch: "Downtown Flagship",
            Date: "2026-10-31",
            Time: "14:23:10",
            SlipID: "SLP-261031-0089",
            SlipNumber: "89",
            LineNo: 1,
            LineID: "LN-89-1",
            StockCode: "SH-901-BLK",
            Description: "Classic Leather Loafer (Black / 42)",
            Selling_Price: 45000,
            Qty: 1,
            UOM: "pair",
            Discount_Amount: 0,
            Amount: 45000,
            Net_Amount: 45000,
            Location: "Downtown Flagship",
            Buying_Price: 31000,
            Buying_Price_Source: "PO-2609-012",
            Profit: 14000,
            Profit_Margin_Pct: 31.1,
          },
          {
            Branch: "Downtown Flagship",
            Date: "2026-10-31",
            Time: "15:02:44",
            SlipID: "SLP-261031-0092",
            SlipNumber: "92",
            LineNo: 1,
            LineID: "LN-92-1",
            StockCode: "SD-402-BRN",
            Description: "Comfort Slide Sandal (Brown / 41)",
            Selling_Price: 28000,
            Qty: 2,
            UOM: "pair",
            Discount_Amount: 2000,
            Amount: 56000,
            Net_Amount: 54000,
            Location: "Downtown Flagship",
            Buying_Price: 19000,
            Buying_Price_Source: "PO-2609-015",
            Profit: 16000,
            Profit_Margin_Pct: 29.6,
          },
          {
            Branch: "CentralStore",
            Date: "2026-10-31",
            Time: "16:15:20",
            SlipID: "SLP-261031-0054",
            SlipNumber: "54",
            LineNo: 1,
            LineID: "LN-54-1",
            StockCode: "SN-108-WHT",
            Description: "Lightweight Runner (White / 39)",
            Selling_Price: 38000,
            Qty: 1,
            UOM: "pair",
            Discount_Amount: 0,
            Amount: 38000,
            Net_Amount: 38000,
            Location: "CentralStore",
            Buying_Price: 26500,
            Buying_Price_Source: "PO-2609-018",
            Profit: 11500,
            Profit_Margin_Pct: 30.2,
          },
        ];
      const filtered = rows.filter((row) => !url.searchParams.get("branch") || row.Branch === url.searchParams.get("branch"));
      return json({ rows: filtered.map((row) => ({ ...row, Group: "Footwear", profit: row.Profit, profit_margin_pct: row.Profit_Margin_Pct })), total: filtered.length, groups: ["Footwear"], branches: DEMO_BRANCHES.map((item) => item.name), facets: {} });
    }

    // 6. Warnings & Alerts
    if (path.includes("/api/warnings")) {
      return json({
        sections: [],
        inventory_mismatch_count: 0,
        sale_numeric_issues: 0,
        purchase_numeric_issues: 0,
        unit_mismatch_count: 0,
        missing_imports: [],
        warnings: [],
      });
    }

    // 7. Wholesale Dashboard & Orders
    if (path.includes("/api/wholesale/dashboard")) {
      return json({
        revenue_metrics: { total_orders_amount: 103800000, received_payments: 88400000, receivables: 15400000 },
        fulfillment: { total_orders: 42, delivered: 34, pending_shipment: 8 },
        top_customers: [
          { name: "Customer Alpha", amount: 32000000, share_pct: 30.8 },
          { name: "Customer Beta", amount: 24500000, share_pct: 23.6 },
          { name: "Customer Gamma", amount: 18200000, share_pct: 17.5 },
        ],
      });
    }

    if (path.includes("/api/wholesale/orders")) {
      return json([
        {
          id: "ord-1001",
          order_number: "ORD-2610-001",
          customer_name: "Customer Alpha",
          order_date: "2026-10-28",
          total_pairs: 120,
          total_amount: 5400000,
          status: "delivered",
          payment_status: "paid",
          delivery_location: "Downtown Gate",
        },
        {
          id: "ord-1002",
          order_number: "ORD-2610-002",
          customer_name: "Customer Beta",
          order_date: "2026-10-30",
          total_pairs: 80,
          total_amount: 3600000,
          status: "in_transit",
          payment_status: "partial",
          delivery_location: "Central Market",
        },
      ]);
    }

    // 7. Wholesale endpoints mock fallback
    if (
      path.includes("/api/wholesale/customers") ||
      path.includes("/api/wholesale/suppliers") ||
      path.includes("/api/wholesale/products") ||
      path.includes("/api/wholesale/carriers") ||
      path.includes("/api/wholesale/places") ||
      path.includes("/api/wholesale/fee-types") ||
      path.includes("/api/wholesale/receivings") ||
      path.includes("/api/wholesale/shipments") ||
      path.includes("/api/wholesale/vouchers") ||
      path.includes("/api/wholesale/supplier-vouchers") ||
      path.includes("/api/wholesale/stock") ||
      path.includes("/api/wholesale/transfers") ||
      path.includes("/api/wholesale/stock-transfers") ||
      path.includes("/api/wholesale/customers/deliveries") ||
      path.includes("/api/wholesale/customers/payments") ||
      path.includes("/api/wholesale/finance/customers") ||
      path.includes("/api/wholesale/warehouse-selling/catalog") ||
      path.includes("/api/wholesale/product-groups") ||
      path.includes("/api/wholesale/colors") ||
      path.includes("/api/wholesale/destinations") ||
      path.includes("/api/wholesale/receiving-gates") ||
      path.includes("/api/wholesale/write-offs")
    ) {
      return json([]);
    }

    // 8. AI Chat Assistant
    if (path.includes("/api/chat/stream") || path.includes("/api/chat/explain/stream")) {
      const sseContent = `event: meta\ndata: {"conversation_id": "demo-conv"}\n\nevent: status\ndata: {"text": "Thinking"}\n\nevent: answer\ndata: {"conversation_id": "demo-conv", "message": {"id": "msg-demo", "role": "assistant", "content": "Hello! I am the **BranchWise Business Copilot**. Based on simulated retail data across your active branches, everything is operating smoothly. How can I assist you further?", "created_at": "${new Date().toISOString()}", "citations": []}}\n\n`;
      return new Response(sseContent, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }

    if (path.includes("/api/chat/frequent-topic")) {
      return json({ topic: "Sales Performance across branches today" });
    }

    if (path.includes("/api/chat")) {
      return json({
        id: "msg-demo",
        role: "assistant",
        content:
          "Hello! I am the **BranchWise Business Copilot**. Based on today's simulated retail data across your 4 active branches:\n\n" +
          "- **Total Revenue**: 48,500,000 Ks (+17.7% vs previous window)\n" +
          "- **Top Performing Branch**: Downtown Flagship (21,500,000 Ks, 30.0% margin)\n" +
          "- **Inventory Reconciliation**: 0 discrepancies detected across the latest snapshots.\n\n" +
          "What metric would you like to inspect next?",
      });
    }

    // Default fallback for any unspecified endpoint
    return json([]);
  };
}

// Automatically activate when loaded
setupDemoMock();
