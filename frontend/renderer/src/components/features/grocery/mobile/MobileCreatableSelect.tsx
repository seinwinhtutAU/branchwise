import React, { useState, useMemo } from "react";
import type { Session } from "@renderer/lib/auth";
import {
  extractGroceryErrorMessage,
  getGroceryApiBaseUrl,
  invalidateGroceryOfflineCaches,
} from "../groceryApi";
import { useToast } from "@renderer/lib/useToast";
import { MobileButton } from "./MobileButton";
import { ChevronDownIcon, XIcon } from "./mobileIcons";

export interface SelectOptionItem {
  id?: number | string;
  name: string;
}

interface MobileCreatableSelectProps {
  session?: Session | null;
  options: SelectOptionItem[];
  value: string;
  onChange: (name: string, id?: number | "") => void;
  endpoint: string;
  label: string;
  newModalTitle: string;
  newInputLabel: string;
  newInputPlaceholder: string;
  emptyOptionLabel?: string;
  allowEmptyOption?: boolean;
  lang: "en" | "my";
  onCreated?: (created: { id: number; name: string }) => void;
  selectClassName?: string;
}

export function MobileCreatableSelect({
  session,
  options = [],
  value,
  onChange,
  endpoint,
  label,
  newModalTitle,
  newInputLabel,
  newInputPlaceholder,
  emptyOptionLabel,
  allowEmptyOption = false,
  lang,
  onCreated,
  selectClassName = "px-3 py-2 text-sm",
}: MobileCreatableSelectProps): React.JSX.Element {
  const showToast = useToast();
  const apiBaseUrl = getGroceryApiBaseUrl();
  const isMy = lang === "my";

  const [isNewPanelOpen, setIsNewPanelOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [localAdded, setLocalAdded] = useState<SelectOptionItem[]>([]);

  const allOptions = useMemo(() => {
    const map = new Map<string, SelectOptionItem>();
    [...options, ...localAdded].forEach((c) => {
      const name = typeof c === "string" ? c : c?.name;
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), typeof c === "string" ? { name: c } : c);
      }
    });
    if (value && !map.has(value.toLowerCase())) {
      map.set(value.toLowerCase(), { name: value });
    }
    return Array.from(map.values());
  }, [options, localAdded, value]);

  const handleSelectChange = (e: React.ChangeEvent<HTMLSelectElement>): void => {
    const selectedName = e.target.value;
    if (!selectedName) {
      onChange("", "");
      return;
    }
    const matched = allOptions.find((c) => c.name === selectedName);
    const matchedId = matched?.id ? Number(matched.id) : "";
    onChange(selectedName, matchedId);
  };

  const handleCreate = async (): Promise<void> => {
    if (isCreating) return;
    const clean = newName.trim();
    if (!clean) {
      showToast("error", isMy ? "အမည် ထည့်သွင်းပါ" : "Please enter a name");
      return;
    }

    const existing = allOptions.find((c) => c.name.toLowerCase() === clean.toLowerCase());
    if (existing) {
      onChange(existing.name, existing.id ? Number(existing.id) : "");
      setNewName("");
      setIsNewPanelOpen(false);
      return;
    }

    setIsCreating(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (session?.access_token) {
        headers["Authorization"] = `Bearer ${session.access_token}`;
      }

      const res = await fetch(`${apiBaseUrl}${endpoint}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: clean }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to create item"));
      }

      const created = await res.json();
      invalidateGroceryOfflineCaches();
      const createdObj = { id: Number(created.id), name: created.name || clean };
      setLocalAdded((prev) => [...prev, createdObj]);
      onChange(createdObj.name, createdObj.id);
      if (onCreated) onCreated(createdObj);

      showToast("success", isMy ? "အသစ်ထည့်သွင်းပြီးပါပြီ" : "Created successfully");
      setNewName("");
      setIsNewPanelOpen(false);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error creating item");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div>
      {/* Label + New text button */}
      <div className="flex items-center justify-between mb-1">
        <label className="text-xs font-semibold text-text-secondary">
          {label}
        </label>
        <button
          type="button"
          onClick={() => {
            setNewName("");
            setIsNewPanelOpen(true);
          }}
          className="text-xs font-bold text-brand hover:underline active:opacity-75"
        >
          + {isMy ? "အသစ်" : "New"}
        </button>
      </div>

      {/* Dropdown Select */}
      <div className="relative flex items-center">
        <select
          value={value}
          onChange={handleSelectChange}
          className={`w-full bg-bg-subtle border border-border rounded-xl pr-8 font-semibold text-text-primary focus:outline-none focus:border-brand focus:bg-bg-base transition appearance-none ${selectClassName}`}
        >
          {allowEmptyOption && (
            <option value="">{emptyOptionLabel || (isMy ? "ရွေးချယ်ပါ..." : "Select...")}</option>
          )}
          {!allowEmptyOption && allOptions.length === 0 && (
            <option value="">{isMy ? "ရွေးချယ်ပါ..." : "Select..."}</option>
          )}
          {allOptions.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
        <ChevronDownIcon className="w-4 h-4 text-text-muted absolute right-2.5 pointer-events-none" />
      </div>

      {/* Bottom Sheet Panel */}
      {isNewPanelOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-[70] flex items-end justify-center backdrop-blur-xs animate-fade-in"
          onClick={() => setIsNewPanelOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-bg-base rounded-t-3xl p-5 space-y-4 border-t border-border shadow-2xl animate-slide-up"
            style={{ paddingBottom: "calc(20px + max(16px, env(safe-area-inset-bottom)))" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-border rounded-full mx-auto -mt-1 mb-1" />

            <div className="flex items-center justify-between border-b border-border pb-3">
              <h3 className="text-sm font-bold text-text-primary">
                {newModalTitle}
              </h3>
              <MobileButton
                variant="ghost"
                size="circle-sm"
                onClick={() => setIsNewPanelOpen(false)}
                title="Close"
              >
                <XIcon className="w-4 h-4" />
              </MobileButton>
            </div>

            <div>
              <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                {newInputLabel} *
              </label>
              <input autoComplete="off"
                type="text"
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleCreate();
                  }
                }}
                placeholder={newInputPlaceholder}
                className="w-full bg-bg-subtle border border-border rounded-xl px-3.5 py-2.5 text-sm font-semibold text-text-primary focus:outline-none focus:border-brand focus:bg-bg-base transition"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <MobileButton
                type="button"
                variant="secondary"
                size="md"
                fullWidth
                onClick={() => setIsNewPanelOpen(false)}
              >
                {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
              </MobileButton>
              <MobileButton
                type="button"
                variant="primary"
                size="md"
                fullWidth
                disabled={isCreating || !newName.trim()}
                onClick={handleCreate}
              >
                {isCreating
                  ? (isMy ? "သိမ်းနေသည်..." : "Creating...")
                  : (isMy ? "ထည့်သွင်းမည်" : "Create")}
              </MobileButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
