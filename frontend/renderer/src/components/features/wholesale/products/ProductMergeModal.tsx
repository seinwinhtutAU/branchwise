import React, { useEffect, useMemo, useState } from "react";
import { type Session } from "@renderer/lib/auth";
import { cn } from "@renderer/lib/utils";
import { useToast } from "@renderer/lib/useToast";
import { Modal } from "@renderer/components/ui/Modal";
import {
  linkWholesaleProduct,
  mergeWholesaleProduct,
  previewMergeWholesaleProduct,
  type WholesaleMergePreview,
  type WholesaleProductWire,
} from "../masterData/masterDataApi";
import { SuggestInput, type SuggestionEntry } from "../shared/formFields";

/** Simple 2-step wizard for combining duplicate products or linking the same physical item. */
export function ProductMergeModal({
  sourceProduct,
  candidates,
  session,
  onCompleted,
  onClose,
}: {
  sourceProduct: WholesaleProductWire;
  candidates: WholesaleProductWire[];
  session: Session;
  onCompleted: (result: WholesaleProductWire) => Promise<void> | void;
  onClose: () => void;
}): React.JSX.Element {
  const showToast = useToast();
  const [otherCodeInput, setOtherCodeInput] = useState("");
  const [otherProductId, setOtherProductId] = useState("");
  const [keepMain, setKeepMain] = useState<"source" | "other">("source");
  const [preview, setPreview] = useState<WholesaleMergePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const otherCandidates = useMemo(
    () =>
      candidates
        .filter((item) => item.product_id !== sourceProduct.product_id)
        .sort((a, b) => a.stock_code.localeCompare(b.stock_code)),
    [candidates, sourceProduct.product_id],
  );

  const suggestions = useMemo<SuggestionEntry[]>(
    () =>
      otherCandidates.flatMap((item) => [
        {
          value: item.stock_code,
          label: `${item.stock_code}${item.description ? ` · ${item.description}` : ""}${!item.active ? " (Inactive)" : ""}`,
          onSelect: () => {
            setOtherCodeInput(item.stock_code);
            setOtherProductId(item.product_id);
          },
        },
        ...(item.stock_aliases ?? []).map((alias) => ({
          value: alias,
          label: `${alias} → ${item.stock_code}`,
          onSelect: () => {
            setOtherCodeInput(item.stock_code);
            setOtherProductId(item.product_id);
          },
        })),
      ]),
    [otherCandidates],
  );

  const otherProduct = useMemo(() => {
    if (otherProductId) {
      const byId = otherCandidates.find((item) => item.product_id === otherProductId);
      if (byId) return byId;
    }
    const q = otherCodeInput.trim().toLowerCase();
    if (!q) return null;
    return (
      otherCandidates.find(
        (item) =>
          item.stock_code.toLowerCase() === q ||
          (item.stock_aliases ?? []).some((alias) => alias.toLowerCase() === q),
      ) ?? null
    );
  }, [otherCandidates, otherCodeInput, otherProductId]);

  const effectiveSource =
    otherProduct && keepMain === "source" ? otherProduct : sourceProduct;
  const effectiveTarget =
    otherProduct && keepMain === "source" ? sourceProduct : otherProduct;

  useEffect(() => {
    if (!otherProduct || !effectiveTarget) {
      setPreview(null);
      setPreviewError("");
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError("");
    void previewMergeWholesaleProduct(
      session,
      effectiveSource.product_id,
      effectiveTarget.product_id,
    )
      .then((data) => {
        if (!cancelled) setPreview(data);
      })
      .catch((err) => {
        if (cancelled) return;
        setPreview(null);
        setPreviewError(
          err instanceof Error ? err.message : "Could not check product status.",
        );
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    effectiveSource.product_id,
    effectiveTarget,
    otherProduct,
    session,
  ]);

  const actionMode: "merge" | "link" | null = preview?.can_merge
    ? "merge"
    : preview?.can_link
      ? "link"
      : null;

  const canConfirm = Boolean(
    otherProduct &&
      effectiveTarget &&
      preview &&
      actionMode &&
      !previewLoading &&
      !submitting,
  );

  async function handleConfirm(): Promise<void> {
    if (!otherProduct || !effectiveTarget || !actionMode) return;
    setSubmitting(true);
    try {
      const result =
        actionMode === "merge"
          ? await mergeWholesaleProduct(
              session,
              effectiveSource.product_id,
              effectiveTarget.product_id,
            )
          : await linkWholesaleProduct(
              session,
              effectiveSource.product_id,
              effectiveTarget.product_id,
            );
      showToast(
        "success",
        actionMode === "merge"
          ? `Combined ${effectiveSource.stock_code} into ${result.stock_code}.`
          : `Linked ${effectiveSource.stock_code} under ${result.stock_code}.`,
      );
      await onCompleted(result);
      onClose();
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Operation failed.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Same product as ${sourceProduct.stock_code}`}
      size="md"
      primaryAction={{
        label:
          actionMode === "merge" && effectiveTarget
            ? `Combine into ${effectiveTarget.stock_code}`
            : actionMode === "link" && effectiveTarget
              ? `Link under ${effectiveTarget.stock_code}`
              : "Confirm",
        onClick: handleConfirm,
        loading: submitting,
        disabled: !canConfirm,
      }}
      secondaryAction={{
        label: "Cancel",
        onClick: onClose,
        disabled: submitting,
      }}
    >
      <div className="space-y-4 text-xs">
        <div>
          <SuggestInput
            label={`1. Which product is the same as ${sourceProduct.stock_code}?`}
            placeholder="Search stock code or description..."
            suggestions={suggestions}
            value={otherCodeInput}
            onChange={(value) => {
              setOtherCodeInput(value);
              setOtherProductId("");
            }}
            confirmOnClose={false}
            className="font-mono uppercase font-semibold placeholder:normal-case placeholder:font-normal placeholder:font-sans"
          />
        </div>

        {otherProduct && (
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-text-primary">
              2. Which stock code should be the main one?
            </div>
            <div className="grid grid-cols-2 gap-2">
              {[
                { key: "source" as const, product: sourceProduct },
                { key: "other" as const, product: otherProduct },
              ].map(({ key, product }) => {
                const selected = keepMain === key;
                return (
                  <button
                    key={product.product_id}
                    type="button"
                    onClick={() => setKeepMain(key)}
                    className={cn(
                      "rounded-lg border p-2.5 text-left transition-colors cursor-pointer",
                      selected
                        ? "border-brand bg-brand-subtle/60"
                        : "border-border bg-bg-base hover:bg-bg-subtle",
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className={cn(
                          "font-mono text-xs font-bold",
                          selected ? "text-brand" : "text-text-primary",
                        )}
                      >
                        {product.stock_code}
                      </span>
                      {selected && (
                        <span className="rounded bg-brand px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          Main
                        </span>
                      )}
                    </div>
                    {product.description && (
                      <div className="mt-1 truncate text-[11px] text-text-muted">
                        {product.description}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {previewLoading && (
          <div className="rounded-lg border border-border bg-bg-subtle p-3 text-text-muted">
            Checking...
          </div>
        )}

        {previewError && (
          <div
            className="rounded-lg border border-error/40 bg-error/10 p-3 text-error"
            role="alert"
          >
            {previewError}
          </div>
        )}

        {preview && !previewLoading && effectiveTarget && (
          <>
            {preview.blockers.length > 0 ? (
              <div
                className="rounded-lg border border-error/40 bg-error/10 p-3 text-error space-y-1"
                role="alert"
              >
                <div className="font-semibold">Cannot combine yet</div>
                {preview.blockers.map((blocker) => (
                  <p key={blocker}>{blocker}</p>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-border bg-bg-subtle p-3 text-text-secondary">
                {actionMode === "merge" ? (
                  <>
                    No orders or stock history yet —{" "}
                    <span className="font-mono font-semibold text-text-primary">
                      {effectiveSource.stock_code}
                    </span>{" "}
                    will be combined into{" "}
                    <span className="font-mono font-semibold text-text-primary">
                      {effectiveTarget.stock_code}
                    </span>
                    .
                  </>
                ) : (
                  <>
                    Already used on past documents — existing orders and vouchers
                    stay untouched, and stock &amp; purchasing will be counted
                    together under{" "}
                    <span className="font-mono font-semibold text-text-primary">
                      {effectiveTarget.stock_code}
                    </span>
                    .
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
