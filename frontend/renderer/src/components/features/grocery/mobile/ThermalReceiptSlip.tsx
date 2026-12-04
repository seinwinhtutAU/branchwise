import React from "react";
import type { ReceiptShareData } from "./receiptImageHelper";

interface ThermalReceiptSlipProps {
  data: ReceiptShareData;
  lang?: "en" | "my";
  className?: string;
}

export function ThermalReceiptSlip({
  data,
  lang = "en",
  className = "",
}: ThermalReceiptSlipProps): React.JSX.Element {
  const isMy = lang === "my";
  return (
    <div className={`max-w-sm w-full mx-auto select-text font-mono text-slate-800 bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden ${className}`}>
      {/* Main Paper Slip */}
      <div className="bg-white px-5 py-5">
        {/* Store Header (Dynamic Branch Name) */}
        <div className="text-center pb-3">
          <h2 className="text-base font-black tracking-tight text-slate-900 font-sans uppercase">
            {data.branchName || "Demo Grocery"}
          </h2>
          <div className="text-[11px] font-bold text-slate-700 mt-1.5 tracking-widest uppercase">
            {isMy ? "ငွေလက်ခံပြေစာ" : "RECEIPT"}
          </div>
        </div>

        {/* Receipt Meta Info (Dashed dividers) */}
        <div className="py-2.5 border-t border-b border-dashed border-slate-300 space-y-1 text-[11px] text-slate-600">
          <div className="flex justify-between">
            <span>{isMy ? "ဘောင်ချာအမှတ်:" : "Receipt No:"}</span>
            <span className="font-bold text-slate-900">{data.saleNo}</span>
          </div>
          <div className="flex justify-between">
            <span>{isMy ? "နေ့စွဲနှင့် အချိန်:" : "Date & Time:"}</span>
            <span>
              {data.orderDate}
              {data.orderTime ? `, ${data.orderTime}` : ""}
            </span>
          </div>
          <div className="flex justify-between">
            <span>{isMy ? "ဝယ်သူ:" : "Customer:"}</span>
            <span>{data.customer || "Walk-in"}</span>
          </div>
          <div className="flex justify-between">
            <span>{isMy ? "ငွေပေးချေမှု:" : "Payment:"}</span>
            <span className="font-bold text-slate-900 uppercase">{data.paymentMethod}</span>
          </div>
        </div>

        {/* Itemized Table Header: Item & Qty, Amount */}
        <div className="pt-3 pb-1 border-b border-slate-200 flex justify-between text-xs font-bold text-slate-500 uppercase tracking-wider">
          <span>{isMy ? "ကုန်ပစ္စည်းနှင့် အရေအတွက်" : "Item & Qty"}</span>
          <span>{isMy ? "ပမာဏ" : "Amount"}</span>
        </div>

        {/* Itemized Purchased Items List */}
        <div className="py-2.5 space-y-2 text-xs">
          {data.items.map((line, idx) => {
            const parts: string[] = [];
            if (line.boxes && line.boxes > 0) parts.push(`${line.boxes} Box`);
            if (line.pieces && line.pieces > 0) parts.push(`${line.pieces} Pcs`);
            const qtyStr = parts.join(" ") || "1 Pc";

            return (
              <div key={idx} className="space-y-0.5">
                <div className="flex justify-between items-baseline">
                  <span className="font-bold text-slate-900 truncate pr-2">{line.name}</span>
                  <span className="font-bold text-slate-900 shrink-0 font-mono">
                    {line.total.toLocaleString()} MMK
                  </span>
                </div>
                <div className="text-xs font-semibold text-slate-500 font-mono">{qtyStr}</div>
              </div>
            );
          })}
        </div>

        {/* Calculations */}
        <div className="pt-2 border-t border-dashed border-slate-300 space-y-1.5 text-xs font-medium">
          <div className="flex justify-between text-slate-600">
            <span>
              {isMy
                ? `စုစုပေါင်း (${data.items.length} မျိုး)`
                : `Subtotal (${data.items.length} ${data.items.length === 1 ? "Item" : "Items"})`}
            </span>
            <span className="text-slate-900 font-semibold font-mono">
              {data.subtotal.toLocaleString()} MMK
            </span>
          </div>
          {data.discount !== undefined && data.discount > 0 && (
            <div className="flex justify-between text-slate-600">
              <span>{isMy ? "လျှော့စျေး" : "Discount"}</span>
              <span className="text-emerald-600 font-semibold font-mono">
                -{data.discount.toLocaleString()} MMK
              </span>
            </div>
          )}

          {/* Total Paid */}
          <div className="flex justify-between text-slate-900 font-semibold pt-1.5 border-t border-slate-200">
            <span>{isMy ? "စုစုပေါင်း ကျသင့်ငွေ" : "Total Paid"}</span>
            <span className="text-slate-900 font-semibold font-mono">
              {data.total.toLocaleString()} MMK
            </span>
          </div>

          {data.paymentMethod === "Cash" && (
            <div className="flex justify-between text-slate-600">
              <span>{isMy ? "လက်ခံရရှိငွေ" : "Received"}</span>
              <span className="text-slate-900 font-semibold font-mono">
                {(data.cashReceived ?? data.total).toLocaleString()} MMK
              </span>
            </div>
          )}

          {data.debt !== undefined && data.debt > 0 && (
            <div className="flex justify-between text-rose-600 font-semibold">
              <span>{isMy ? "အကြွေးကျန်ငွေ" : "Customer Debt"}</span>
              <span className="font-mono">{data.debt.toLocaleString()} MMK</span>
            </div>
          )}
        </div>

        {/* Footer Message */}
        <div className="mt-4 pt-3 border-t border-dashed border-slate-300 text-center">
          <p className="text-xs font-semibold text-slate-700">
            {isMy ? "ဝယ်ယူအားပေးမှုအတွက် ကျေးဇူးတင်ပါသည်!" : "Thank you for your purchase!"}
          </p>
        </div>
      </div>
    </div>
  );
}
