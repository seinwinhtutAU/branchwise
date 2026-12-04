import React, {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useState,
} from "react";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { CloseIcon, PencilIcon, PlusIcon } from "@renderer/components/ui/icons";

const MAX_ALIASES = 20;
const MAX_CODE_LENGTH = 100;

export type ProductStockAliasesCommitResult =
  | { ok: true; aliases: string[] }
  | { ok: false; error: string };

export interface ProductStockAliasesInputHandle {
  commitPending: () => ProductStockAliasesCommitResult;
}

/** Manage additional unique alias codes which resolve to this product. */
export const ProductStockAliasesInput = forwardRef<
  ProductStockAliasesInputHandle,
  {
    aliases: string[];
    onChange: (aliases: string[]) => void;
    onMakePrimary?: (alias: string) => void;
    primaryCode?: string;
    knownCodes?: { code: string; productId?: string; productLabel: string }[];
    currentProductId?: string;
  }
>(function ProductStockAliasesInput(
  {
    aliases,
    onChange,
    onMakePrimary,
    primaryCode = "",
    knownCodes = [],
    currentProductId,
  },
  ref,
): React.JSX.Element {
  const [newAlias, setNewAlias] = useState("");
  const [editingAlias, setEditingAlias] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");

  const validateCandidate = useCallback(
    (rawValue: string, ignoreAlias?: string): string => {
      const candidate = rawValue.trim().toUpperCase();
      if (!candidate) return "";
      if (candidate.length > MAX_CODE_LENGTH) {
        return `Alias code cannot exceed ${MAX_CODE_LENGTH} characters.`;
      }
      if (
        candidate === primaryCode.trim().toUpperCase() ||
        aliases.some(
          (entry) =>
            entry !== ignoreAlias && entry.toUpperCase() === candidate,
        )
      ) {
        return "Already added to this product.";
      }
      const owner = knownCodes.find(
        (entry) => entry.code.trim().toUpperCase() === candidate,
      );
      if (owner && owner.productId !== currentProductId) {
        return `${candidate} is already used by product ${owner.productLabel}.`;
      }
      return "";
    },
    [aliases, currentProductId, knownCodes, primaryCode],
  );

  const validationMessage = useMemo(() => {
    if (aliases.length >= MAX_ALIASES && newAlias.trim()) {
      return `Maximum ${MAX_ALIASES} alias codes reached.`;
    }
    return validateCandidate(newAlias);
  }, [aliases.length, newAlias, validateCandidate]);

  const editValidationMessage = useMemo(
    () => (editingAlias ? validateCandidate(editingValue, editingAlias) : ""),
    [editingAlias, editingValue, validateCandidate],
  );

  const addAlias = useCallback(
    (value: string): boolean => {
      const alias = value.trim().toUpperCase();
      if (!alias || aliases.length >= MAX_ALIASES || validateCandidate(alias)) {
        return false;
      }
      onChange([...aliases, alias]);
      setNewAlias("");
      return true;
    },
    [aliases, onChange, validateCandidate],
  );

  const commitAliasEdit = useCallback(() => {
    if (!editingAlias) return;
    const nextCode = editingValue.trim().toUpperCase();
    if (!nextCode || validateCandidate(nextCode, editingAlias)) return;
    onChange(aliases.map((entry) => (entry === editingAlias ? nextCode : entry)));
    setEditingAlias(null);
    setEditingValue("");
  }, [aliases, editingAlias, editingValue, onChange, validateCandidate]);

  useImperativeHandle(
    ref,
    () => ({
      commitPending: (): ProductStockAliasesCommitResult => {
        let nextAliases = aliases;
        if (editingAlias) {
          const editedCode = editingValue.trim().toUpperCase();
          if (!editedCode) {
            return { ok: false, error: "Alias code cannot be blank." };
          }
          const editErr = validateCandidate(editedCode, editingAlias);
          if (editErr) {
            return { ok: false, error: editErr };
          }
          nextAliases = nextAliases.map((entry) =>
            entry === editingAlias ? editedCode : entry,
          );
          onChange(nextAliases);
          setEditingAlias(null);
          setEditingValue("");
        }

        const draft = newAlias.trim().toUpperCase();
        if (draft) {
          if (nextAliases.length >= MAX_ALIASES) {
            return {
              ok: false,
              error: `Maximum ${MAX_ALIASES} alias codes reached.`,
            };
          }
          const duplicateInNext =
            draft === primaryCode.trim().toUpperCase() ||
            nextAliases.some((entry) => entry.toUpperCase() === draft);
          if (duplicateInNext) {
            return { ok: false, error: "Already added to this product." };
          }
          const addErr = validateCandidate(draft);
          if (addErr) {
            return { ok: false, error: addErr };
          }
          nextAliases = [...nextAliases, draft];
          onChange(nextAliases);
          setNewAlias("");
        }

        return { ok: true, aliases: nextAliases };
      },
    }),
    [
      aliases,
      editingAlias,
      editingValue,
      newAlias,
      onChange,
      primaryCode,
      validateCandidate,
    ],
  );

  const canSwapPrimary = Boolean(onMakePrimary && primaryCode.trim());

  return (
    <div className="space-y-2">
      {aliases.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {aliases.map((alias) =>
            editingAlias === alias ? (
              <div
                key={alias}
                className="inline-flex items-center gap-1 rounded-md border border-brand bg-bg-base px-1.5 py-0.5"
              >
                <Input
                  size="sm"
                  value={editingValue}
                  onChange={(e) => setEditingValue(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitAliasEdit();
                    } else if (e.key === "Escape") {
                      setEditingAlias(null);
                      setEditingValue("");
                    }
                  }}
                  className="h-6 w-28 font-mono text-xs uppercase"
                  autoFocus
                />
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={!editingValue.trim() || Boolean(editValidationMessage)}
                  onClick={commitAliasEdit}
                  className="h-6 px-2 text-[11px]"
                >
                  Save
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditingAlias(null);
                    setEditingValue("");
                  }}
                  className="h-6 px-1.5 text-[11px]"
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <span
                key={alias}
                className="inline-flex items-center gap-1 rounded-md border border-brand/50 bg-brand-subtle px-2 py-1 font-mono text-xs font-semibold text-brand shadow-2xs"
              >
                {canSwapPrimary ? (
                  <button
                    type="button"
                    onClick={() => onMakePrimary?.(alias)}
                    className="hover:underline cursor-pointer"
                    title={`Swap ${alias} as main stock code`}
                  >
                    {alias}
                  </button>
                ) : (
                  <span>{alias}</span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setEditingAlias(alias);
                    setEditingValue(alias);
                  }}
                  className="rounded p-0.5 hover:bg-brand/20 transition-colors cursor-pointer text-brand"
                  aria-label={`Edit alias ${alias}`}
                  title={`Edit alias ${alias}`}
                >
                  <PencilIcon className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={() =>
                    onChange(aliases.filter((entry) => entry !== alias))
                  }
                  className="rounded p-0.5 hover:bg-brand/20 transition-colors cursor-pointer text-brand"
                  aria-label={`Remove alias ${alias}`}
                  title={`Remove alias ${alias}`}
                >
                  <CloseIcon className="h-3 w-3" />
                </button>
              </span>
            ),
          )}
        </div>
      )}
      {editValidationMessage && (
        <p className="text-xs font-medium text-error" role="alert">
          {editValidationMessage}
        </p>
      )}
      <div className="flex gap-2">
        <Input
          size="sm"
          value={newAlias}
          onChange={(event) => setNewAlias(event.target.value.toUpperCase())}
          onBlur={() => {
            if (newAlias.trim()) {
              addAlias(newAlias);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addAlias(newAlias);
            }
          }}
          placeholder="Add an alias stock code (e.g. A1002)"
          className="font-mono uppercase font-bold placeholder:normal-case placeholder:font-normal placeholder:font-sans"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => addAlias(newAlias)}
          disabled={!newAlias.trim() || Boolean(validationMessage) || aliases.length >= MAX_ALIASES}
          className="h-8 shrink-0 gap-1.5 font-semibold text-brand border-brand/40 bg-brand-subtle/50 hover:bg-brand hover:text-white hover:border-brand shadow-xs transition-all disabled:opacity-40 disabled:pointer-events-none"
        >
          <PlusIcon className="h-3.5 w-3.5" />
          <span>Add</span>
        </Button>
      </div>
      {validationMessage && (
        <p className="text-xs font-medium text-error" role="alert">
          {validationMessage}
        </p>
      )}
      {aliases.length > 0 && canSwapPrimary && (
        <p className="text-[11px] text-text-muted">
          Click an alias code to swap it with the main stock code ({aliases.length}/{MAX_ALIASES}).
        </p>
      )}
    </div>
  );
});
