import React from "react";
import {
  type SupplierVoucher,
  voucherSubtotal,
  voucherAmount,
  paidAmount,
  paymentStatus,
  discountAmount,
} from "./supplierVouchers";
import {
  formatDate,
  formatKyat,
  parseColorQty,
} from "@renderer/components/features/wholesale/shared/shared";
import {
  PAIRS_PER,
  formatSets,
  formatTotalSets,
  pricedAmount,
  type Unit,
  type UnitConversions,
} from "@renderer/components/features/wholesale/shared/units";
import { colorChips } from "@renderer/components/features/wholesale/shared/colorChips";

export interface VoucherPrintDocumentProps {
  voucher: SupplierVoucher;
}

function renderColorPairs(
  breakdown: string | null | undefined,
  unit: Unit,
  conversions: UnitConversions = PAIRS_PER,
): React.JSX.Element {
  const entries = parseColorQty(breakdown);
  if (!entries || entries.length === 0) {
    return <span className="text-neutral-400">—</span>;
  }

  const chips = colorChips(entries, unit, conversions);

  return (
    <div className="flex flex-col gap-0.5">
      {chips.map(({ color, pairs }) => (
        <div
          key={color.toLowerCase()}
          className="text-[9.5px] leading-tight whitespace-nowrap"
        >
          <span className="font-semibold text-neutral-900 capitalize">
            {color}
          </span>
          <span className="text-neutral-400 mx-1">:</span>
          <span className="font-medium text-neutral-700">{pairs} pairs</span>
        </div>
      ))}
    </div>
  );
}

export function VoucherPrintDocument({
  voucher,
}: VoucherPrintDocumentProps): React.JSX.Element {
  const subtotal = voucherSubtotal(voucher);
  const total = voucherAmount(voucher);
  const discountVal = discountAmount(
    voucher.discount_kind,
    voucher.discount_value ?? 0,
    subtotal,
    voucher.discount_exchange_rate,
  );
  const paid = paidAmount(voucher);
  const balance = total - paid;
  const payStatus = paymentStatus(voucher);
  const printDate = new Date().toLocaleString();

  return (
    <div className="w-full bg-white font-sans text-neutral-900 leading-normal text-[10.5px]">
      {/* Header */}
      <div className="flex items-start justify-between border-b-2 border-neutral-900 pb-2.5">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-neutral-900">
            BranchWise Wholesale
          </h1>
          <p className="mt-0.5 text-[10px] text-neutral-500">
            Supplier Purchase Voucher
          </p>
        </div>
        <div className="text-right">
          <div className="inline-block rounded border border-neutral-900 bg-white px-2.5 py-0.5 font-mono text-xs font-bold text-neutral-900">
            {voucher.voucher_no}
          </div>
          <p className="mt-0.5 text-[9px] text-neutral-400">
            Printed: {printDate}
          </p>
        </div>
      </div>

      {/* Meta & Supplier Details - Integrated Seamless Layout */}
      <div className="mt-3 grid grid-cols-2 gap-6 pb-3 border-b border-neutral-200 text-[10.5px]">
        <div>
          <span className="text-[9px] font-bold uppercase tracking-wider text-neutral-400 block mb-0.5">
            Supplier
          </span>
          <p className="text-xs font-bold text-neutral-900">
            {voucher.supplier_name || "—"}
          </p>
          {voucher.receiving_gate && (
            <p className="mt-0.5 text-neutral-600">
              <span className="text-neutral-400">Receiving Gate:</span>{" "}
              {voucher.receiving_gate}
            </p>
          )}
          {voucher.carrier_name && (
            <p className="mt-0.5 text-neutral-600">
              <span className="text-neutral-400">Carrier / Cargo:</span>{" "}
              {voucher.carrier_name}
            </p>
          )}
          {voucher.note && (
            <p className="mt-0.5 text-neutral-600">
              <span className="text-neutral-400">Note:</span> {voucher.note}
            </p>
          )}
        </div>

        <div className="flex justify-end">
          <div className="w-60 space-y-1">
            <div className="flex justify-between">
              <span className="text-neutral-500">Voucher Date:</span>
              <span className="font-mono font-medium text-neutral-900">
                {formatDate(voucher.voucher_date)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-neutral-500">Total Packages:</span>
              <span className="font-mono font-medium text-neutral-900">
                {voucher.total_packages || 0} packages
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-neutral-500">Payment Status:</span>
              <span className="font-semibold text-neutral-900">
                {payStatus === "paid"
                  ? "Paid"
                  : payStatus === "partial"
                    ? "Partly paid"
                    : "Unpaid"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Lines Table */}
      <div className="mt-3">
        <table className="w-full border-collapse text-left text-[10px]">
          <thead>
            <tr className="border-b-2 border-neutral-900 bg-neutral-50/80 text-neutral-700 text-[9px] uppercase font-bold tracking-wider">
              <th className="py-1.5 px-1.5 w-6 text-center">#</th>
              <th className="py-1.5 px-2">Product / Stock Code</th>
              <th className="py-1.5 px-2 w-[22%]">Colors</th>
              <th className="py-1.5 px-2 text-right w-[15%]">Quantity</th>
              <th className="py-1.5 px-2 text-right w-[13%]">Unit Buying Price</th>
              <th className="py-1.5 px-2 text-right w-[8%]">Received</th>
              <th className="py-1.5 px-2 text-right w-[12%]">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-200 border-b border-neutral-300">
            {voucher.lines.map((line, idx) => {
              const lineTotal = pricedAmount(
                line.quantity_pairs,
                line.unit,
                line.buying_price,
                line.unit_conversions,
              );
              const qtyDisplay =
                line.unit === "pair"
                  ? `${line.quantity_pairs} pairs`
                  : `${formatSets(line.quantity_pairs, line.unit_conversions)} (${line.quantity_pairs} pairs)`;

              return (
                <tr
                  key={line.voucher_line_id || idx}
                  className="align-top hover:bg-neutral-50/50"
                >
                  <td className="py-1.5 px-1.5 text-center text-neutral-400 font-mono text-[9px]">
                    {idx + 1}
                  </td>
                  <td className="py-1.5 px-2">
                    <div className="flex items-baseline gap-1.5 flex-wrap">
                      <span className="font-mono font-bold text-neutral-900">
                        {line.display_stock_code || line.stock_code}
                      </span>
                      {line.product_group && (
                        <span className="text-[9px] font-medium text-neutral-500">
                          ({line.product_group})
                        </span>
                      )}
                    </div>
                    {line.description && (
                      <p className="text-neutral-600 text-[9px] leading-tight mt-0.5">
                        {line.description}
                      </p>
                    )}
                  </td>
                  <td className="py-1.5 px-2">
                    {renderColorPairs(
                      line.color_breakdown,
                      line.unit,
                      line.unit_conversions,
                    )}
                  </td>
                  <td className="py-1.5 px-2 text-right font-medium whitespace-nowrap text-[10px]">
                    {qtyDisplay}
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono text-[10px] whitespace-nowrap text-neutral-800">
                    {formatKyat(line.buying_price)}
                    {line.currency_code && line.currency_code !== "MMK" && (
                      <span className="block text-[8.5px] text-neutral-500 whitespace-nowrap">
                        ({line.original_buying_price} {line.currency_code})
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono text-[10px] whitespace-nowrap text-neutral-700">
                    {typeof line.received_quantity_pairs === "number" &&
                    line.received_quantity_pairs > 0
                      ? `${line.received_quantity_pairs} prs`
                      : "—"}
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono font-bold text-[10px] whitespace-nowrap text-neutral-900">
                    {formatKyat(lineTotal)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Summary Section - Integrated with Table Margins */}
      <div className="mt-3 flex justify-end">
        <div className="w-64 text-[10.5px]">
          <div className="space-y-1 border-b border-neutral-200 pb-2">
            <div className="flex justify-between text-neutral-600">
              <span>Total Quantity:</span>
              <span className="font-mono font-semibold text-neutral-900">
                {formatTotalSets(voucher.total_quantity_pairs)}
              </span>
            </div>
            {typeof voucher.received_quantity_pairs === "number" &&
              voucher.received_quantity_pairs > 0 && (
                <div className="flex justify-between text-neutral-600">
                  <span>Total Received:</span>
                  <span className="font-mono text-neutral-800">
                    {formatTotalSets(voucher.received_quantity_pairs)}
                  </span>
                </div>
              )}
            {discountVal > 0 && (
              <>
                <div className="flex justify-between text-neutral-600 pt-1">
                  <span>Subtotal:</span>
                  <span className="font-mono">{formatKyat(subtotal)}</span>
                </div>
                <div className="flex justify-between text-emerald-700">
                  <span>
                    Discount ({voucher.discount_kind === "percent" ? "%" : "MMK"}):
                  </span>
                  <span className="font-mono">-{formatKyat(discountVal)}</span>
                </div>
              </>
            )}
          </div>

          <div className="space-y-1 pt-2">
            <div className="flex justify-between font-bold text-neutral-900">
              <span>Total Amount:</span>
              <span className="font-mono text-xs">{formatKyat(total)}</span>
            </div>
            <div className="flex justify-between text-neutral-700">
              <span>Paid Amount:</span>
              <span className="font-mono text-emerald-700 font-semibold">
                {formatKyat(paid)}
              </span>
            </div>
            <div className="flex justify-between font-bold text-neutral-900 border-t border-neutral-900 pt-1 mt-1">
              <span>Left to pay:</span>
              <span
                className={`font-mono text-xs ${balance > 0 ? "text-amber-700" : "text-neutral-900"}`}
              >
                {formatKyat(balance)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Payments History if present */}
      {voucher.payment.payments.length > 0 && (
        <div className="mt-3">
          <h4 className="text-[9px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
            Payment Records
          </h4>
          <table className="w-full border-b border-neutral-200 text-[9.5px]">
            <thead>
              <tr className="border-b border-neutral-300 text-neutral-600 text-[8.5px] uppercase font-bold tracking-wider">
                <th className="py-1 px-1.5 text-left">Date</th>
                <th className="py-1 px-1.5 text-right">Amount</th>
                <th className="py-1 px-1.5 text-left">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {voucher.payment.payments.map((p, idx) => (
                <tr key={p.payment_id || idx}>
                  <td className="py-1 px-1.5 font-mono text-neutral-600 whitespace-nowrap">
                    {formatDate(p.paid_on)}
                  </td>
                  <td className="py-1 px-1.5 text-right font-mono font-semibold text-neutral-800 whitespace-nowrap">
                    {formatKyat(p.amount)}
                  </td>
                  <td className="py-1 px-1.5 text-neutral-600">
                    {p.note || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Signatures */}
      <div className="mt-8 pt-3 border-t border-neutral-300 grid grid-cols-3 gap-8 text-center text-[9.5px] text-neutral-600">
        <div>
          <div className="h-7 border-b border-dashed border-neutral-400" />
          <p className="mt-1.5 font-medium">Prepared By</p>
        </div>
        <div>
          <div className="h-7 border-b border-dashed border-neutral-400" />
          <p className="mt-1.5 font-medium">Warehouse Received By</p>
        </div>
        <div>
          <div className="h-7 border-b border-dashed border-neutral-400" />
          <p className="mt-1.5 font-medium">Authorized Signature</p>
        </div>
      </div>
    </div>
  );
}
