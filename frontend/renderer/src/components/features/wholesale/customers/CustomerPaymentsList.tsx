import React, { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { PencilIcon, TrashIcon } from "@renderer/components/ui/icons";
import {
  formatDate,
  formatKyat,
} from "@renderer/components/features/wholesale/shared/shared";
import {
  invalidateWholesaleCustomers,
  invalidateWholesaleVouchers,
} from "@renderer/components/features/wholesale/shared/queryKeys";
import { deleteCustomerPayment } from "@renderer/components/features/wholesale/vouchers/supplierVouchersApi";
import { getProductImageUrl } from "@renderer/components/features/wholesale/masterData/masterDataApi";
import { ProductPhotoViewerModal } from "@renderer/components/features/wholesale/shared/ProductPhotoViewerModal";
import { CustomerPaymentDialog } from "./CustomerPaymentDialog";

export interface CustomerPayment {
  paymentId: string;
  paidOn: string;
  amount: number;
  currencyCode?: string;
  originalAmount?: number | null;
  exchangeRate?: number | null;
  note?: string;
  imageUrl?: string | null;
  imageUrls?: string[];
}

/** The running-account payments a customer has made, newest first. */
export function CustomerPaymentsList({
  session,
  payments,
  customerId,
  customerName = "",
  balanceDue = 0,
  todayRate = 0,
}: {
  session?: Session;
  payments: CustomerPayment[];
  customerId?: string | null;
  customerName?: string;
  balanceDue?: number;
  todayRate?: number;
}): React.JSX.Element {
  const showToast = useToast();
  const queryClient = useQueryClient();
  const [pendingDelete, setPendingDelete] = useState<CustomerPayment | null>(
    null,
  );
  const [editingPayment, setEditingPayment] =
    useState<CustomerPayment | null>(null);
  const [viewerPayment, setViewerPayment] = useState<CustomerPayment | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);

  function paymentPhotoList(p: CustomerPayment): string[] {
    if (p.imageUrls && p.imageUrls.length > 0) return p.imageUrls;
    return p.imageUrl ? [p.imageUrl] : [];
  }

  const sortedPayments = useMemo(
    () =>
      [...payments].sort((a, b) =>
        (b.paidOn || "").localeCompare(a.paidOn || ""),
      ),
    [payments],
  );

  async function handleConfirmDelete(): Promise<void> {
    if (!session || !pendingDelete?.paymentId) return;
    setDeleting(true);
    try {
      await deleteCustomerPayment(session, pendingDelete.paymentId);
      await Promise.all([
        invalidateWholesaleVouchers(queryClient),
        invalidateWholesaleCustomers(queryClient),
        queryClient.invalidateQueries({
          queryKey: ["wholesale", "customer-payments"],
        }),
      ]);
      showToast("success", "Customer payment deleted.");
      setPendingDelete(null);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not remove payment.",
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <TableContainer className="bg-bg-base">
        <Thead>
          <Tr className="hover:bg-transparent">
            <Th className="px-4 py-2.5 min-w-[115px]">Date</Th>
            <Th className="px-4 py-2.5 min-w-[220px]">Note</Th>
            <Th className="px-4 py-2.5 min-w-[140px] text-right">Amount</Th>
            <Th className="px-4 py-2.5 min-w-[85px] text-center">Photo</Th>
            <Th className="w-24 border-r-0 px-4 py-2.5 text-right">Actions</Th>
          </Tr>
        </Thead>
        <Tbody>
          {sortedPayments.map((p, i) => {
            const photos = paymentPhotoList(p);
            return (
              <Tr key={`${p.paymentId}-${i}`}>
                <Td className="px-4 py-3 whitespace-nowrap text-xs text-text-secondary tabular-nums">
                  {formatDate(p.paidOn)}
                </Td>
                <Td className="px-4 py-3 max-w-[320px] truncate text-xs text-text-primary">
                  {p.note || "Payment received"}
                </Td>
                <Td className="px-4 py-3 text-right whitespace-nowrap font-mono tabular-nums">
                  <div className="font-semibold text-success">
                    +{formatKyat(p.amount)}
                  </div>
                  {p.currencyCode &&
                    p.currencyCode !== "MMK" &&
                    p.originalAmount != null && (
                      <div className="text-[11px] text-text-muted">
                        {p.originalAmount.toLocaleString()} {p.currencyCode}
                      </div>
                    )}
                </Td>
                <Td className="px-4 py-3 text-center whitespace-nowrap">
                  {photos.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setViewerPayment(p)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-bg-subtle px-1.5 py-1 transition hover:border-brand"
                      title="View payment photos"
                    >
                      <img
                        src={getProductImageUrl(photos[0]) ?? photos[0]}
                        alt="Payment slip"
                        className="h-6 w-6 rounded object-cover"
                      />
                      {photos.length > 1 ? (
                        <span className="font-mono text-[11px] font-semibold text-text-secondary">
                          +{photos.length - 1}
                        </span>
                      ) : null}
                    </button>
                  ) : (
                    <span className="text-text-muted">—</span>
                  )}
                </Td>
                <Td className="border-r-0 px-4 py-3 text-right whitespace-nowrap">
                  {session && p.paymentId ? (
                    <div className="inline-flex items-center gap-1">
                      {customerName && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditingPayment(p)}
                          className="h-7 px-1.5 text-text-secondary hover:text-brand"
                          title="Edit payment"
                        >
                          <PencilIcon className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setPendingDelete(p)}
                        className="h-7 px-1.5 text-error hover:bg-error-subtle"
                        title="Delete payment"
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <span className="text-text-muted">—</span>
                  )}
                </Td>
              </Tr>
            );
          })}
        </Tbody>
      </TableContainer>

      <ConfirmDialog
        isOpen={Boolean(pendingDelete)}
        title="Delete customer payment"
        message={
          pendingDelete
            ? `Delete the ${formatKyat(pendingDelete.amount)} payment recorded on ${formatDate(pendingDelete.paidOn)}?`
            : ""
        }
        confirmLabel="Delete payment"
        confirmVariant="destructive"
        loading={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />

      {session && customerName && (
        <CustomerPaymentDialog
          open={Boolean(editingPayment)}
          onClose={() => setEditingPayment(null)}
          session={session}
          customerId={customerId}
          customerName={customerName}
          balanceDue={balanceDue}
          todayRate={todayRate}
          initialPayment={editingPayment}
        />
      )}

      <ProductPhotoViewerModal
        isOpen={Boolean(viewerPayment)}
        onClose={() => setViewerPayment(null)}
        stockCode={customerName || "Payment"}
        description={
          viewerPayment
            ? `Payment photos · ${formatDate(viewerPayment.paidOn)}`
            : "Payment photos"
        }
        initialIndex={0}
        photos={(viewerPayment ? paymentPhotoList(viewerPayment) : []).map(
          (url, idx) => ({
            id: `payment-photo-${idx}`,
            url: getProductImageUrl(url) ?? url,
          }),
        )}
      />
    </>
  );
}
