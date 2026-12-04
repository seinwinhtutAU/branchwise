import React, { useState, useEffect, type ReactNode } from "react";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { Input } from "./Input";
import { TrashIcon, WarningIcon, CheckIcon } from "./icons";

export interface ImpactItem {
  label: string;
  count?: number | string;
  detail?: string;
  severity?: "danger" | "warning" | "info";
}

export interface DangerConfirmDialogProps {
  isOpen: boolean;
  title: string;
  description?: ReactNode;
  impactTitle?: string;
  impactItems?: ImpactItem[];
  blockingMessage?: string | null;
  expectedMatch: string;
  typeInstruction?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  size?: "sm" | "md" | "lg";
}

export function DangerConfirmDialog({
  isOpen,
  title,
  description,
  impactTitle = "Impact Preview",
  impactItems,
  blockingMessage,
  expectedMatch,
  typeInstruction,
  confirmLabel = "Permanently Delete",
  cancelLabel = "Cancel",
  loading = false,
  onConfirm,
  onCancel,
  size = "md",
}: DangerConfirmDialogProps): React.JSX.Element | null {
  const [typedValue, setTypedValue] = useState("");

  useEffect(() => {
    if (isOpen) {
      setTypedValue("");
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const normalizedExpected = expectedMatch.trim();
  const isMatch = typedValue.trim() === normalizedExpected;
  const isBlocked = Boolean(blockingMessage);
  const canSubmit = isMatch && !isBlocked && !loading;

  return (
    <Modal
      title={title}
      size={size}
      loading={loading}
      onClose={onCancel}
      onSubmit={() => {
        if (canSubmit) void onConfirm();
      }}
      actions={
        <>
          <Button
            type="button"
            variant="secondary"
            size="md"
            onClick={onCancel}
            disabled={loading}
          >
            {cancelLabel}
          </Button>
          <Button
            type="submit"
            variant="destructive"
            size="md"
            loading={loading}
            disabled={!canSubmit}
            className="gap-1.5"
          >
            <TrashIcon className="h-4 w-4" />
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        {/* Warning Banner */}
        <div className="flex items-start gap-3 rounded-xl border border-error/30 bg-error-subtle/50 p-3.5 text-error">
          <WarningIcon className="h-5 w-5 shrink-0 mt-0.5 text-error" />
          <div className="flex-1 text-xs sm:text-sm">
            <p className="font-semibold text-text-primary">
              High-Risk Permanent Action
            </p>
            <p className="text-text-secondary mt-0.5 text-xs">
              {description ||
                "This action cannot be undone. Once deleted, all associated records will be permanently purged from the database."}
            </p>
          </div>
        </div>

        {/* Blocking Warning if deletion cannot proceed */}
        {isBlocked && (
          <div className="rounded-xl border border-error bg-error/10 p-3.5 text-xs text-error font-medium leading-relaxed">
            <span className="font-bold block mb-1">Deletion Blocked:</span>
            {blockingMessage}
          </div>
        )}

        {/* Impact Preview List */}
        {impactItems && impactItems.length > 0 && (
          <div className="rounded-xl border border-border/80 bg-bg-subtle/50 p-3.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-text-muted mb-2.5">
              {impactTitle}
            </h4>
            <div className="flex flex-col gap-2">
              {impactItems.map((item, index) => {
                const isItemDanger = item.severity === "danger";
                return (
                  <div
                    key={index}
                    className="flex items-center justify-between text-xs py-1 px-2 rounded-lg bg-bg-base/80 border border-border/50"
                  >
                    <span className="font-medium text-text-primary">
                      {item.label}
                    </span>
                    <div className="flex items-center gap-2">
                      {item.detail && (
                        <span className="text-text-muted text-[11px]">
                          {item.detail}
                        </span>
                      )}
                      {item.count !== undefined && (
                        <span
                          className={`font-mono font-bold px-2 py-0.5 rounded-full text-[11px] ${
                            isItemDanger
                              ? "bg-error/15 text-error"
                              : "bg-brand-subtle text-brand"
                          }`}
                        >
                          {item.count}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Type to confirm section */}
        {!isBlocked && (
          <div className="flex flex-col gap-2 pt-1 border-t border-border/60">
            <label className="text-xs text-text-secondary leading-normal">
              {typeInstruction || (
                <>
                  To confirm permanent deletion, please type{" "}
                  <strong className="font-mono text-text-primary font-bold select-all bg-bg-subtle px-1.5 py-0.5 rounded border border-border">
                    {normalizedExpected}
                  </strong>{" "}
                  below:
                </>
              )}
            </label>
            <div className="relative">
              <Input
                value={typedValue}
                onChange={(e) => setTypedValue(e.target.value)}
                placeholder={`Type ${normalizedExpected} to confirm`}
                disabled={loading}
                autoFocus
                className={`font-mono text-sm tracking-wide ${
                  isMatch
                    ? "border-success focus:border-success focus:ring-success/20 pr-9"
                    : ""
                }`}
              />
              {isMatch && (
                <div className="absolute right-2.5 top-1/2 -translate-y-1/2 text-success pointer-events-none">
                  <CheckIcon className="h-4 w-4" />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
