import React, { useEffect, useRef } from "react";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { Modal } from "@renderer/components/ui/Modal";

export interface ContactFormCopy {
  /** "customer" or "supplier", used in the title and the Save button. */
  noun: string;
  nameLabel: string;
  phoneLabel: string;
  addressLabel?: string;
  namePlaceholder: string;
  phonePlaceholder: string;
  addressPlaceholder: string;
}

/** Add or edit a customer or supplier: name, phone and address. */
export function ContactFormModal({
  copy,
  isEdit,
  name,
  setName,
  phone,
  setPhone,
  address,
  setAddress,
  saving,
  initialFocus = "name",
  existingNames,
  onSave,
  onClose,
}: {
  copy: ContactFormCopy;
  isEdit: boolean;
  name: string;
  setName: (value: string) => void;
  phone: string;
  setPhone: (value: string) => void;
  address: string;
  setAddress: (value: string) => void;
  saving: boolean;
  initialFocus?: "name" | "phone" | "address";
  existingNames?: string[];
  onSave: () => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const target =
      initialFocus === "phone"
        ? phoneRef.current
        : initialFocus === "address"
          ? addressRef.current
          : nameRef.current;
    window.requestAnimationFrame(() => target?.focus());
  }, [initialFocus]);

  const trimmed = name.trim().toLowerCase();
  const isDuplicate = Boolean(
    !isEdit &&
      trimmed &&
      existingNames?.some((n) => n.trim().toLowerCase() === trimmed),
  );
  const canSubmit = !saving && Boolean(name.trim()) && !isDuplicate;

  const label =
    "block font-semibold text-text-muted uppercase tracking-wider mb-1";
  return (
    <Modal
      open
      onClose={onClose}
      title={isEdit ? `Edit ${copy.noun}` : `New ${copy.noun}`}
      size="sm"
      actions={
        <>
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="contact-form-modal"
            variant="primary"
            loading={saving}
            disabled={!canSubmit}
          >
            {isEdit ? "Save" : `Save ${copy.noun}`}
          </Button>
        </>
      }
    >
      <form
        id="contact-form-modal"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) void onSave();
        }}
        className="space-y-3 text-xs"
      >
        <div>
          <label className={label}>
            {copy.nameLabel} <span className="text-error">*</span>
          </label>
          <Input
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={copy.namePlaceholder}
          />
          {isDuplicate && (
            <p className="mt-1 text-xs text-error" role="alert">
              A {copy.noun} named &ldquo;{name.trim()}&rdquo; already exists.
            </p>
          )}
        </div>
        <div>
          <label className={label}>
            {copy.phoneLabel}{" "}
            <span className="font-normal normal-case text-text-muted">
              (optional)
            </span>
          </label>
          <Input
            ref={phoneRef}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder={copy.phonePlaceholder}
          />
        </div>
        <div>
          <label className={label}>
            {copy.addressLabel ?? "Address"}{" "}
            <span className="font-normal normal-case text-text-muted">
              (optional)
            </span>
          </label>
          <Input
            ref={addressRef}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder={copy.addressPlaceholder}
          />
        </div>
      </form>
    </Modal>
  );
}
