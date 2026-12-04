import { useEffect, useMemo, useState } from "react";
import type { Session } from "@renderer/lib/auth";
import { cn } from "@renderer/lib/utils";
import { formatRetailDateTime } from "@renderer/lib/retailDateTime";
import {
  SimpleDataTable,
  type DataTableColumn,
  type DataTableFilter,
} from "../SimpleDataTable";

export type InventorySubTab =
  "imported" | "lowStock" | "deadStock" | "agedStock";

interface Props {
  session: Session;
  branchOptions: string[];
  branchFilter?: string;
  // Set only when another section (the dashboard's Inventory tab) sends the user here
  // for a specific list; a plain nav click leaves it unset and lands on Imported Data.
  initialTab?: InventorySubTab;
  // Changes on every such request. The page stays built while you are elsewhere, so a new
  // request has to switch the tab even when it asks for the list it is already showing.
  targetToken?: number;
}

const SUB_TABS: { id: InventorySubTab; label: string }[] = [
  { id: "imported", label: "Imported Data" },
  { id: "lowStock", label: "Low Stock" },
  { id: "deadStock", label: "Dead Stock" },
  { id: "agedStock", label: "Aged Stock" },
];

interface InventoryRow {
  Branch: string | null;
  Snapshot_At: string;
  StockCode: string;
  Description: string;
  Group: string | null;
  On_Hand_Qty: number | null;
  Buying_Price: number | null;
  Selling_Price: number | null;
  Location: string | null;
}

const INVENTORY_COLUMNS: DataTableColumn<InventoryRow>[] = [
  { key: "Branch", label: "Branch" },
  {
    key: "Snapshot_At",
    label: "Last Updated",
    format: (value) => formatRetailDateTime(String(value)),
  },
  { key: "StockCode", label: "Stock Code", copyable: true },
  { key: "Description", label: "Description" },
  { key: "Group", label: "Group" },
  { key: "On_Hand_Qty", label: "On Hand Qty", align: "right" },
  { key: "Buying_Price", label: "Buying Price", align: "right" },
  { key: "Selling_Price", label: "Selling Price", align: "right" },
  { key: "Location", label: "Location" },
];

interface LowStockRow {
  Branch: string | null;
  StockCode: string;
  Description: string;
  Status: "Critical" | "Low" | "Watch";
  On_Hand_Qty: number;
  Days_Left: number;
}

const LOW_STOCK_COLUMNS: DataTableColumn<LowStockRow>[] = [
  { key: "Branch", label: "Branch" },
  { key: "Status", label: "Status" },
  { key: "StockCode", label: "Stock Code", copyable: true },
  { key: "Description", label: "Description" },
  { key: "On_Hand_Qty", label: "On Hand Qty", align: "right" },
  { key: "Days_Left", label: "Est. Days Left", align: "right" },
];

interface DeadStockRow {
  Branch: string | null;
  StockCode: string;
  Description: string;
  Category: string | null;
  On_Hand_Qty: number;
  // Both null together means never sold at all, not just "not recently" — see
  // backend/app/services/dashboard.py's _last_sale_dates.
  Last_Sold_At: string | null;
  Days_Since_Last_Sale: number | null;
}

function formatDaysUnsold(value: unknown): string {
  return value === null || value === undefined ? "Never sold" : `${value} days`;
}

const DEAD_STOCK_COLUMNS: DataTableColumn<DeadStockRow>[] = [
  {
    key: "Branch",
    label: "Branch",
    columnFilter: { type: "text", serverParam: "branch_contains" },
  },
  {
    key: "StockCode",
    label: "Stock Code",
    copyable: true,
    columnFilter: { type: "text", serverParam: "stock_code" },
  },
  {
    key: "Description",
    label: "Description",
    columnFilter: { type: "text", serverParam: "description" },
  },
  {
    key: "Category",
    label: "Category",
    columnFilter: { type: "text", serverParam: "category" },
  },
  {
    key: "On_Hand_Qty",
    label: "On Hand Qty",
    align: "right",
    columnFilter: {
      type: "number",
      minParam: "on_hand_min",
      maxParam: "on_hand_max",
    },
  },
  {
    key: "Days_Since_Last_Sale",
    label: "Days Unsold",
    align: "right",
    format: formatDaysUnsold,
    columnFilter: {
      type: "number",
      minParam: "min_days_unsold",
      maxParam: "max_days_unsold",
      presets: [
        { label: "3+ months", value: "90" },
        { label: "4+ months", value: "120" },
        { label: "5+ months", value: "150" },
        { label: "6+ months", value: "180" },
      ],
    },
  },
];

interface AgedStockRow {
  Branch: string | null;
  StockCode: string;
  Description: string;
  On_Hand_Qty: number;
  Last_Purchased_At: string;
  Days_In_Stock: number;
}

const AGED_STOCK_COLUMNS: DataTableColumn<AgedStockRow>[] = [
  { key: "Branch", label: "Branch" },
  { key: "StockCode", label: "Stock Code", copyable: true },
  { key: "Description", label: "Description" },
  { key: "On_Hand_Qty", label: "On Hand Qty", align: "right" },
  { key: "Last_Purchased_At", label: "Last Purchased" },
  {
    key: "Days_In_Stock",
    label: "Days in Stock",
    align: "right",
    format: (value) => `${value} days`,
  },
];

export function InventoryPage({
  session,
  branchOptions,
  branchFilter = "",
  initialTab,
  targetToken,
}: Props): React.JSX.Element {
  const [tab, setTab] = useState<InventorySubTab>(initialTab ?? "imported");

  useEffect(() => {
    if (targetToken && initialTab) setTab(initialTab);
  }, [targetToken, initialTab]);

  const inventoryFilters: DataTableFilter<InventoryRow>[] = useMemo(
    () => [
      {
        type: "search",
        keys: ["StockCode", "Description"],
        placeholder: "Stock code or description",
        serverParam: "search",
      },
      { type: "select", key: "Group", label: "Group", serverParam: "group" },
      {
        type: "dateRange",
        key: "Snapshot_At",
        label: "Last Updated",
        serverParam: { from: "date_from", to: "date_to" },
      },
    ],
    [],
  );

  const lowStockFilters: DataTableFilter<LowStockRow>[] = useMemo(
    () => [
      {
        type: "search",
        keys: ["StockCode", "Description"],
        placeholder: "Stock code or description",
        serverParam: "search",
      },
    ],
    [],
  );

  const deadStockFilters: DataTableFilter<DeadStockRow>[] = useMemo(
    () => [
      {
        type: "search",
        keys: ["StockCode", "Description"],
        placeholder: "Stock code or description",
        serverParam: "search",
      },
    ],
    [],
  );

  const agedStockFilters: DataTableFilter<AgedStockRow>[] = useMemo(
    () => [
      {
        type: "search",
        keys: ["StockCode", "Description"],
        placeholder: "Stock code or description",
        serverParam: "search",
      },
    ],
    [],
  );

  const subTabSwitcher = (
    <div className="flex items-center gap-1.5 pt-0.5">
      <span className="text-xs text-text-muted font-medium mr-1 select-none">
        View:
      </span>
      {SUB_TABS.map((subTab) => (
        <button
          key={subTab.id}
          type="button"
          onClick={() => setTab(subTab.id)}
          className={cn(
            "px-2.5 py-0.5 text-xs font-medium rounded transition-colors cursor-pointer",
            tab === subTab.id
              ? "bg-brand/10 text-brand font-semibold shadow-2xs"
              : "text-text-muted hover:text-text-primary hover:bg-bg-subtle",
          )}
        >
          {subTab.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {tab === "imported" && (
        <SimpleDataTable<InventoryRow>
          session={session}
          endpoint="/api/inventory"
          title="Inventory"
          description="Current stock on hand across branches."
          icon={<div className="h-3 w-5 rounded-sm bg-sky-400 shrink-0" />}
          columns={INVENTORY_COLUMNS}
          filters={inventoryFilters}
          branchFilter={branchFilter}
          branchOptions={branchOptions}
          rowKey={(row, i) => `${row.StockCode}-${row.Branch}-${i}`}
          emptyTitle="No inventory yet"
          emptyDescription="Import an inventory file to see it here."
          serverPaged
          headerAddon={subTabSwitcher}
        />
      )}

      {tab === "lowStock" && (
        <SimpleDataTable<LowStockRow>
          session={session}
          endpoint="/api/inventory/low-stock"
          title="Inventory (Low Stock)"
          description="Products estimated to run out soon based on sales velocity."
          icon={<div className="h-3 w-5 rounded-sm bg-sky-400 shrink-0" />}
          columns={LOW_STOCK_COLUMNS}
          filters={lowStockFilters}
          branchFilter={branchFilter}
          branchOptions={branchOptions}
          rowKey={(row, i) => `${row.StockCode}-${row.Branch}-${i}`}
          emptyTitle="Nothing running low"
          emptyDescription="No product is estimated to run out soon based on recent sales velocity."
          serverPaged
          headerAddon={subTabSwitcher}
        />
      )}

      {tab === "deadStock" && (
        <SimpleDataTable<DeadStockRow>
          session={session}
          endpoint="/api/inventory/dead-stock"
          title="Inventory (Dead Stock)"
          description="Products with no sales in the last 90 days."
          icon={<div className="h-3 w-5 rounded-sm bg-sky-400 shrink-0" />}
          columns={DEAD_STOCK_COLUMNS}
          filters={deadStockFilters}
          branchFilter={branchFilter}
          branchOptions={branchOptions}
          rowKey={(row, i) => `${row.StockCode}-${row.Branch}-${i}`}
          emptyTitle="No dead stock"
          emptyDescription="Nothing on hand has gone 90 days without a sale."
          serverPaged
          headerAddon={subTabSwitcher}
        />
      )}

      {tab === "agedStock" && (
        <SimpleDataTable<AgedStockRow>
          session={session}
          endpoint="/api/inventory/aged-stock"
          title="Inventory (Aged Stock)"
          description="Products on the shelf that were last bought more than 180 days ago."
          icon={<div className="h-3 w-5 rounded-sm bg-sky-400 shrink-0" />}
          columns={AGED_STOCK_COLUMNS}
          filters={agedStockFilters}
          branchFilter={branchFilter}
          branchOptions={branchOptions}
          rowKey={(row, i) => `${row.StockCode}-${row.Branch}-${i}`}
          emptyTitle="No aged stock"
          emptyDescription="Nothing on the shelf was last bought more than 180 days ago."
          serverPaged
          headerAddon={subTabSwitcher}
        />
      )}
    </div>
  );
}

export default InventoryPage;
