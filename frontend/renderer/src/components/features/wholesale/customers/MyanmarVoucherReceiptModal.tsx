import React, { useState } from "react";
import { Button } from "@renderer/components/ui/Button";
import { Modal } from "@renderer/components/ui/Modal";
import { cn } from "@renderer/lib/utils";

export interface ReceiptLineItem {
  stockCode: string;
  description: string;
  colorText: string;
  quantity: number;
  unitLabel: string;
  pricePerPair: number;
  amount: number;
}

export interface MyanmarReceiptData {
  voucherNo: string;
  customerName: string;
  address: string;
  soldOn: string;
  paymentMethod: string;
  items: ReceiptLineItem[];
  subtotal: number;
  discount: number;
  netTotal: number;
  paid: number;
  balance: number;
}

interface MyanmarVoucherReceiptModalProps {
  open: boolean;
  data: MyanmarReceiptData | null;
  onClose: () => void;
}

const I18N = {
  my: {
    voucherTag: "ငွေရှင်းဘောင်ချာ",
    custLabel: "အမည်",
    noLabel: "ဘောင်ချာအမှတ်",
    addrLabel: "လိပ်စာ",
    dateLabel: "ရက်စွဲ",
    colNo: "စဉ်",
    colItem: "ပစ္စည်းအမည်",
    colQtyGroup: "အရေအတွက်",
    colQty: "ခုရေ",
    colUnit: "ယူနစ်",
    colPrice: "ဈေးနှုန်း",
    colAmount: "သင့်ငွေ",
    payLabel: "ပေးချေမှု :",
    sigBuyer: "ဝယ်ယူသူ",
    sigSeller: "ရောင်းချသူ",
    sumSub: "စုစုပေါင်း",
    sumDisc: "လျှော့ဈေး",
    sumNet: "သင့်ငွေ",
    sumPaid: "ပေးငွေ",
    sumBal: "ကျန်ငွေ",
  },
  en: {
    voucherTag: "CASH / CREDIT VOUCHER",
    custLabel: "Customer",
    noLabel: "Voucher No",
    addrLabel: "Address",
    dateLabel: "Date",
    colNo: "No.",
    colItem: "Item Description",
    colQtyGroup: "Quantity",
    colQty: "Qty",
    colUnit: "Unit",
    colPrice: "Price",
    colAmount: "Amount",
    payLabel: "Payment:",
    sigBuyer: "Buyer",
    sigSeller: "Seller",
    sumSub: "Subtotal",
    sumDisc: "Discount",
    sumNet: "Net Total",
    sumPaid: "Paid",
    sumBal: "Balance",
  },
} as const;

function fmt(n: number): string {
  return Math.round(n || 0).toLocaleString("en-US");
}

export function MyanmarVoucherReceiptModal({
  open,
  data,
  onClose,
}: MyanmarVoucherReceiptModalProps): React.JSX.Element | null {
  const [lang, setLang] = useState<"my" | "en">("my");
  if (!open || !data) return null;

  const t = I18N[lang];
  const minRows = Math.max(data.items.length, 12);

  return (
    <Modal open={open} onClose={onClose} title="Receipt" size="xl">
      <div className="space-y-3">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-border bg-bg-subtle p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setLang("my")}
              className={cn(
                "rounded-md px-2.5 py-1 font-medium transition cursor-pointer",
                lang === "my"
                  ? "bg-brand text-white"
                  : "text-text-muted hover:text-text-primary",
              )}
            >
              မြန်မာ
            </button>
            <button
              type="button"
              onClick={() => setLang("en")}
              className={cn(
                "rounded-md px-2.5 py-1 font-medium transition cursor-pointer",
                lang === "en"
                  ? "bg-brand text-white"
                  : "text-text-muted hover:text-text-primary",
              )}
            >
              English
            </button>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={() => window.print()}
            >
              Print / Save PDF
            </Button>
          </div>
        </div>

        {/* Authentic Myanmar Paper Voucher (light bluish-purple tint, softer borders) */}
        <div
          id="myanmar-voucher-receipt"
          className="mx-auto max-w-[640px] rounded-lg border border-indigo-200 bg-[#f4f5ff] px-6 py-6 text-[12px] leading-snug text-slate-800 shadow-sm sm:px-8 sm:py-7"
          style={{
            fontFamily:
              '"Padauk", "Noto Sans Myanmar", "Pyidaungsu", system-ui, -apple-system, sans-serif',
          }}
        >
          {/* Shop Header */}
          <div className="flex items-center justify-between border-b border-indigo-300/80 pb-3">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-indigo-400 bg-white/70 text-sm font-black tracking-tighter text-indigo-950">
                AT
              </div>
              <div>
                <div className="text-xl font-black tracking-tight text-indigo-950">
                  အောင်သစ္စာ
                </div>
                <div className="text-[11px] font-semibold text-slate-600">
                  BKK ဖိနပ်လက်ကား / လက်လီ ဖြန့်ချိရေး
                </div>
              </div>
            </div>
            <div className="rounded border border-indigo-300 bg-white/60 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-indigo-900">
              {t.voucherTag}
            </div>
          </div>

          {/* Meta Info (Customer, Voucher No, Address, Date - No Phone) */}
          <div className="grid grid-cols-12 gap-x-4 gap-y-2 py-3 text-[12px]">
            <div className="col-span-6 flex items-baseline gap-1.5">
              <span className="shrink-0 font-bold text-slate-700">{t.custLabel}</span>
              <span className="flex-1 border-b border-dotted border-indigo-300 px-1 font-semibold text-slate-900">
                {data.customerName}
              </span>
            </div>
            <div className="col-span-6 flex items-baseline gap-1.5">
              <span className="shrink-0 font-bold text-slate-700">{t.noLabel}</span>
              <span className="flex-1 border-b border-dotted border-indigo-300 px-1 font-mono font-semibold text-slate-900">
                {data.voucherNo}
              </span>
            </div>
            <div className="col-span-7 flex items-baseline gap-1.5">
              <span className="shrink-0 font-bold text-slate-700">{t.addrLabel}</span>
              <span className="flex-1 border-b border-dotted border-indigo-300 px-1 text-slate-800">
                {data.address || "—"}
              </span>
            </div>
            <div className="col-span-5 flex items-baseline gap-1.5">
              <span className="shrink-0 font-bold text-slate-700">{t.dateLabel}</span>
              <span className="flex-1 border-b border-dotted border-indigo-300 px-1 font-mono text-slate-800">
                {data.soldOn}
              </span>
            </div>
          </div>

          {/* Grid Table (Continuous rows for buyer, no grouping) */}
          <table className="w-full border-collapse border border-indigo-300 bg-white/60 text-[12px]">
            <thead>
              <tr className="bg-[#e7e9ff] text-indigo-950">
                <th
                  rowSpan={2}
                  className="w-9 border border-indigo-300 px-1.5 py-1.5 text-center font-bold"
                >
                  {t.colNo}
                </th>
                <th
                  rowSpan={2}
                  className="border border-indigo-300 px-2 py-1.5 text-left font-bold"
                >
                  {t.colItem}
                </th>
                <th
                  colSpan={2}
                  className="border border-indigo-300 px-1.5 py-1 text-center font-bold"
                >
                  {t.colQtyGroup}
                </th>
                <th
                  rowSpan={2}
                  className="w-20 border border-indigo-300 px-2 py-1.5 text-right font-bold"
                >
                  {t.colPrice}
                </th>
                <th
                  rowSpan={2}
                  className="w-24 border border-indigo-300 px-2 py-1.5 text-right font-bold"
                >
                  {t.colAmount}
                </th>
              </tr>
              <tr className="bg-[#e7e9ff] text-indigo-950">
                <th className="w-12 border border-indigo-300 px-1.5 py-0.5 text-center text-[11px] font-bold">
                  {t.colQty}
                </th>
                <th className="w-14 border border-indigo-300 px-1.5 py-0.5 text-center text-[11px] font-bold">
                  {t.colUnit}
                </th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: minRows }).map((_, idx) => {
                const item = data.items[idx];
                if (!item) {
                  return (
                    <tr key={`empty-${idx}`} className="h-6">
                      <td className="border-x border-b border-indigo-200/70" />
                      <td className="border-x border-b border-indigo-200/70" />
                      <td className="border-x border-b border-indigo-200/70" />
                      <td className="border-x border-b border-indigo-200/70" />
                      <td className="border-x border-b border-indigo-200/70" />
                      <td className="border-x border-b border-indigo-200/70" />
                    </tr>
                  );
                }
                return (
                  <tr key={`${item.stockCode}-${idx}`}>
                    <td className="border-x border-b border-indigo-200 px-1.5 py-1 text-center font-mono">
                      {idx + 1}
                    </td>
                    <td className="border-x border-b border-indigo-200 px-2 py-1 font-medium">
                      {item.stockCode}
                      {item.description ? ` ${item.description}` : ""}
                      {item.colorText ? ` (${item.colorText})` : ""}
                    </td>
                    <td className="border-x border-b border-indigo-200 px-1.5 py-1 text-center font-mono">
                      {item.quantity}
                    </td>
                    <td className="border-x border-b border-indigo-200 px-1.5 py-1 text-center">
                      {item.unitLabel}
                    </td>
                    <td className="border-x border-b border-indigo-200 px-2 py-1 text-right font-mono">
                      {fmt(item.pricePerPair)}
                    </td>
                    <td className="border-x border-b border-indigo-200 px-2 py-1 text-right font-mono font-semibold">
                      {fmt(item.amount)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {/* Bottom Footer: Left Payment + Signatures, Right 5-Row Summary */}
          <div className="grid grid-cols-12 items-start">
            <div className="col-span-6 flex min-h-[125px] flex-col justify-between pr-4 pt-3">
              <div className="text-[12px]">
                <span className="font-bold text-slate-700">{t.payLabel}</span>
                <span className="ml-1 font-semibold text-slate-900">{data.paymentMethod}</span>
              </div>
              <div className="grid grid-cols-2 gap-6 pt-10 text-center text-[11px] font-semibold text-slate-600">
                <div>
                  <div className="border-t border-indigo-300 pt-1">
                    {t.sigBuyer}
                  </div>
                </div>
                <div>
                  <div className="border-t border-indigo-300 pt-1">
                    {t.sigSeller}
                  </div>
                </div>
              </div>
            </div>

            <div className="col-span-6">
              <table className="w-full border-collapse border-x border-b border-indigo-300 bg-white/60 text-[12px]">
                <tbody>
                  <tr>
                    <td className="w-28 border border-indigo-300 px-2 py-1 font-bold text-slate-700">
                      {t.sumSub}
                    </td>
                    <td className="border border-indigo-300 px-2 py-1 text-right font-mono font-semibold">
                      {fmt(data.subtotal)}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-indigo-300 px-2 py-1 font-bold text-slate-700">
                      {t.sumDisc}
                    </td>
                    <td className="border border-indigo-300 px-2 py-1 text-right font-mono">
                      {fmt(data.discount)}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-indigo-300 px-2 py-1 font-bold text-slate-700">
                      {t.sumNet}
                    </td>
                    <td className="border border-indigo-300 px-2 py-1 text-right font-mono font-bold text-indigo-950">
                      {fmt(data.netTotal)}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-indigo-300 px-2 py-1 font-bold text-slate-700">
                      {t.sumPaid}
                    </td>
                    <td className="border border-indigo-300 px-2 py-1 text-right font-mono">
                      {fmt(data.paid)}
                    </td>
                  </tr>
                  <tr className="bg-[#e7e9ff]">
                    <td className="border border-indigo-300 px-2 py-1 font-bold text-indigo-950">
                      {t.sumBal}
                    </td>
                    <td className="border border-indigo-300 px-2 py-1 text-right font-mono font-bold text-indigo-950">
                      {fmt(data.balance)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
