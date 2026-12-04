import type { DataTableColumn } from "@renderer/components/features/SimpleDataTable";
import { formatBuyingPriceSource } from "@renderer/lib/buyingPriceSource";
import {
  formatRetailDate,
  formatRetailTime,
} from "@renderer/lib/retailDateTime";

export interface SaleRow {
  Branch: string | null;
  Date: string;
  Time: string | null;
  SlipID: string;
  SlipNumber: string;
  LineNo: number;
  LineID: string;
  StockCode: string;
  Description: string;
  Selling_Price: number | null;
  Qty: number | null;
  UOM: string | null;
  Discount_Amount: number | null;
  Amount: number | null;
  Net_Amount: number | null;
  Location: string | null;
  Buying_Price: number | null;
  Buying_Price_Source: string | null;
  Profit: number | null;
  Profit_Margin_Pct: number | null;
}

export const SALE_COLUMNS: DataTableColumn<SaleRow>[] = [
  { key: "Branch", label: "Branch" },
  {
    key: "Date",
    label: "Date",
    format: (value) => formatRetailDate(String(value)),
  },
  {
    key: "Time",
    label: "Time",
    format: (value) => formatRetailTime(value as string | null),
  },
  { key: "SlipID", label: "Slip ID" },
  { key: "SlipNumber", label: "Slip Number" },
  { key: "LineNo", label: "Line No", align: "right" },
  { key: "LineID", label: "Line ID" },
  { key: "StockCode", label: "Stock Code", copyable: true },
  { key: "Description", label: "Description" },
  { key: "Selling_Price", label: "Selling Price", align: "right" },
  { key: "Qty", label: "Qty", align: "right" },
  { key: "UOM", label: "UOM" },
  { key: "Discount_Amount", label: "Discount Amount", align: "right" },
  { key: "Amount", label: "Amount", align: "right" },
  { key: "Net_Amount", label: "Net Amount", align: "right" },
  { key: "Location", label: "Location" },
  { key: "Buying_Price", label: "Buying Price", align: "right" },
  {
    key: "Buying_Price_Source",
    label: "Buying Price Source",
    format: (value) => formatBuyingPriceSource(value as string | null),
  },
  { key: "Profit", label: "Profit", align: "right" },
  {
    key: "Profit_Margin_Pct",
    label: "Profit Margin %",
    align: "right",
    format: (value) =>
      value === null || value === undefined
        ? "—"
        : `${(value as number).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`,
  },
];

export interface PurchaseRow {
  Branch: string | null;
  PurchaseNumber: string | null;
  Date: string;
  StockCode: string;
  Description: string;
  Quantity: number | null;
  UOM: string | null;
  Buying_Price: number | null;
  Location: string | null;
}

export const PURCHASE_COLUMNS: DataTableColumn<PurchaseRow>[] = [
  { key: "PurchaseNumber", label: "Purchase Number", copyable: true },
  { key: "Branch", label: "Branch" },
  {
    key: "Date",
    label: "Date",
    format: (value) => formatRetailDate(String(value)),
  },
  { key: "StockCode", label: "Stock Code", copyable: true },
  { key: "Description", label: "Description" },
  { key: "Quantity", label: "Quantity", align: "right" },
  { key: "UOM", label: "UOM" },
  { key: "Buying_Price", label: "Buying Price", align: "right" },
  { key: "Location", label: "Location" },
];
